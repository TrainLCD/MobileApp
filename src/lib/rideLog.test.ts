// openDatabaseSync はモジュール読み込み時に呼ばれるため、DB のモックは
// jest.mock のファクトリ内で作り、requireMock で取り出す
jest.mock('expo-sqlite', () => {
  const db = {
    execAsync: jest.fn(() => Promise.resolve()),
    runAsync: jest.fn(() => Promise.resolve()),
    getAllAsync: jest.fn(() => Promise.resolve([])),
    getFirstAsync: jest.fn(() => Promise.resolve(null)),
    withTransactionAsync: jest.fn((task: () => Promise<void>) => task()),
  };
  return { openDatabaseSync: jest.fn(() => db), __mockDb: db };
});

import {
  appendRideStop,
  deleteAllRideLogs,
  enqueueRideLogMutation,
  getRideSessionsStartedBetween,
  hasRideLogs,
  insertRideSession,
  type RideStopRecord,
  updateRideStopDeparture,
} from './rideLog';

const mockDb = jest.requireMock('expo-sqlite').__mockDb as {
  execAsync: jest.Mock;
  runAsync: jest.Mock;
  getAllAsync: jest.Mock;
  getFirstAsync: jest.Mock;
  withTransactionAsync: jest.Mock;
};

// 初期化の列の確認(PRAGMA table_info)と、乗車・駅の読み出しを SQL で振り分ける。
// 初期化はモジュールで1度だけなので、どのテストで走っても読み出しの結果を取り違えない
const mockReads = (sessions: unknown[], stops: unknown[]) => {
  mockDb.getAllAsync.mockImplementation((sql: string) => {
    if (sql.startsWith('PRAGMA')) {
      return Promise.resolve([]);
    }
    return Promise.resolve(
      sql.includes('FROM ride_sessions') ? sessions : stops
    );
  });
};

const stop = (seq: number, overrides: Partial<RideStopRecord> = {}) => ({
  seq,
  stationId: 100 + seq,
  stationGroupId: 200 + seq,
  stationName: `駅${seq}`,
  lineId: 11,
  lineName: '中央線快速',
  lineColor: '#F15A22',
  kind: 'arrived' as const,
  arrivedAt: 1_000 * seq,
  departedAt: null,
  distanceFromPrevious: 500,
  distanceSource: 'haversine' as const,
  latitude: null,
  longitude: null,
  pathFromPrevious: null,
  prefectureId: null,
  etaMinutesFromPrevious: null,
  ...overrides,
});

afterEach(() => {
  jest.clearAllMocks();
});

describe('rideLog', () => {
  it('最初の書き込みの前にテーブルを作り、外部キー制約を有効にする', async () => {
    await insertRideSession(
      {
        id: 's1',
        startedAt: 0,
        endedAt: 1_000,
        lineId: 11,
        lineName: '中央線快速',
        lineColor: '#F15A22',
        trainTypeId: null,
        direction: 'INBOUND',
      },
      [stop(0, { arrivedAt: null }), stop(1)]
    );
    const sqls = (mockDb.execAsync.mock.calls as unknown as string[][]).map(
      ([sql]) => sql
    );
    expect(sqls[0]).toBe('PRAGMA foreign_keys = ON;');
    expect(
      sqls.some((q) => q.includes('CREATE TABLE IF NOT EXISTS ride_sessions'))
    ).toBe(true);
    expect(
      sqls.some((q) => q.includes('CREATE TABLE IF NOT EXISTS ride_stops'))
    ).toBe(true);
    // 座標の列が無い古いテーブル(table_info が列を返さない)には列を足す
    expect(sqls).toEqual(
      expect.arrayContaining([
        'ALTER TABLE ride_stops ADD COLUMN lineSymbol TEXT;',
        'ALTER TABLE ride_stops ADD COLUMN stationNumber TEXT;',
        'ALTER TABLE ride_stops ADD COLUMN lineSymbolShape TEXT;',
        'ALTER TABLE ride_stops ADD COLUMN latitude REAL;',
        'ALTER TABLE ride_stops ADD COLUMN longitude REAL;',
        'ALTER TABLE ride_stops ADD COLUMN pathFromPrevious TEXT;',
        'ALTER TABLE ride_stops ADD COLUMN prefectureId INTEGER;',
        'ALTER TABLE ride_stops ADD COLUMN etaMinutesFromPrevious REAL;',
      ])
    );

    // セッション1行と駅2行を1トランザクションで書く
    expect(mockDb.withTransactionAsync).toHaveBeenCalledTimes(1);
    expect(mockDb.runAsync).toHaveBeenCalledTimes(3);
    expect(mockDb.runAsync.mock.calls[0]).toEqual([
      expect.stringContaining('INSERT INTO ride_sessions'),
      ['s1', 0, 1_000, 11, '中央線快速', '#F15A22', null, 'INBOUND'],
    ]);
    expect(mockDb.runAsync.mock.calls[1]).toEqual([
      expect.stringContaining('INSERT INTO ride_stops'),
      [
        's1',
        0,
        100,
        200,
        '駅0',
        11,
        '中央線快速',
        '#F15A22',
        null,
        null,
        null,
        'arrived',
        null,
        null,
        500,
        'haversine',
        null,
        null,
        null,
        null,
        null,
      ],
    ]);
  });

  it('駅の座標と、あいだに通った駅の座標を書く', async () => {
    await appendRideStop(
      's1',
      stop(2, {
        latitude: 35.6812,
        longitude: 139.7671,
        pathFromPrevious: [
          { latitude: 35.6918, longitude: 139.7709 },
          { latitude: 35.6995, longitude: 139.765 },
        ],
      })
    );
    const [, params] = mockDb.runAsync.mock.calls[0] as [string, unknown[]];
    expect(params.slice(-5, -2)).toEqual([
      35.6812,
      139.7671,
      '[[35.6918,139.7709],[35.6995,139.765]]',
    ]);
  });

  it('座標の列がすでにあるテーブルには列を足さない', async () => {
    await jest.isolateModulesAsync(async () => {
      const db = jest.requireMock('expo-sqlite').__mockDb as typeof mockDb;
      db.getAllAsync.mockImplementation((sql: string) =>
        Promise.resolve(
          sql.startsWith('PRAGMA')
            ? [
                { name: 'lineSymbol' },
                { name: 'stationNumber' },
                { name: 'lineSymbolShape' },
                { name: 'latitude' },
                { name: 'longitude' },
                { name: 'pathFromPrevious' },
                { name: 'prefectureId' },
                { name: 'etaMinutesFromPrevious' },
              ]
            : []
        )
      );
      const { ensureRideLogDbInitialized } = require('./rideLog');
      await ensureRideLogDbInitialized();
      const sqls = (db.execAsync.mock.calls as unknown as string[][]).map(
        ([sql]) => sql
      );
      expect(sqls.some((q) => q.startsWith('ALTER TABLE'))).toBe(false);
    });
  });

  it('駅番号と記号の形を追加した駅に書き、古い駅と一緒に読み戻す', async () => {
    const numbering = {
      lineSymbol: 'JY',
      stationNumber: 'JY-04',
      lineSymbolShape: 'SQUARE',
    };
    await appendRideStop('s1', stop(1, numbering));
    const [sql, params] = mockDb.runAsync.mock.calls[0];
    expect(sql).toContain('lineSymbol, stationNumber, lineSymbolShape');
    expect(params.slice(8, 11)).toEqual(['JY', 'JY-04', 'SQUARE']);
    mockReads(
      [{ id: 's1' }],
      [
        { sessionId: 's1', ...stop(0), stationNumber: null },
        { sessionId: 's1', ...stop(1, numbering) },
      ]
    );
    const [session] = await getRideSessionsStartedBetween(0, 2000);
    expect(mockDb.getAllAsync).toHaveBeenCalledWith(
      expect.stringContaining(
        's.lineSymbol, s.stationNumber, s.lineSymbolShape'
      ),
      [0, 2000]
    );
    expect(session.stops[0].stationNumber).toBeNull();
    expect(session.stops[1]).toMatchObject(numbering);
  });

  it('駅の都道府県を書く', async () => {
    await appendRideStop('s1', stop(2, { prefectureId: 13 }));
    const [, params] = mockDb.runAsync.mock.calls[0] as [string, unknown[]];
    expect(params.at(-2)).toBe(13);
  });

  it('ETA 上の所要時間を書く', async () => {
    await appendRideStop('s1', stop(2, { etaMinutesFromPrevious: 2.5 }));
    const [sql, params] = mockDb.runAsync.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('etaMinutesFromPrevious');
    expect(params.at(-1)).toBe(2.5);
  });

  it('到着した駅を足すと終了時刻も進める', async () => {
    await appendRideStop('s1', stop(2));
    expect(mockDb.runAsync).toHaveBeenCalledTimes(2);
    expect(mockDb.runAsync.mock.calls[1]).toEqual([
      'UPDATE ride_sessions SET endedAt = ? WHERE id = ?',
      [2_000, 's1'],
    ]);
  });

  it('通過駅を足しても終了時刻は進めない', async () => {
    await appendRideStop('s1', stop(2, { kind: 'passed' }));
    expect(mockDb.runAsync).toHaveBeenCalledTimes(1);
  });

  it('発車時刻を書き足す', async () => {
    await updateRideStopDeparture('s1', 2, 3_000);
    expect(mockDb.runAsync).toHaveBeenCalledWith(
      'UPDATE ride_stops SET departedAt = ? WHERE sessionId = ? AND seq = ?',
      [3_000, 's1', 2]
    );
  });

  it('全件削除はセッションを消し、駅の行は外部キーで一緒に消す', async () => {
    await deleteAllRideLogs();
    expect(mockDb.execAsync).toHaveBeenLastCalledWith(
      'DELETE FROM ride_sessions;'
    );
  });

  it('全件削除は、先に積まれた書き込みが終わってから実行する', async () => {
    let finishWrite: () => void = () => {};
    const pendingWrite = enqueueRideLogMutation(
      () =>
        new Promise<void>((resolve) => {
          finishWrite = resolve;
        })
    );
    const deletion = deleteAllRideLogs();
    await Promise.resolve();
    await Promise.resolve();
    expect(mockDb.execAsync).not.toHaveBeenCalledWith(
      'DELETE FROM ride_sessions;'
    );

    finishWrite();
    await pendingWrite;
    await deletion;
    expect(mockDb.execAsync).toHaveBeenLastCalledWith(
      'DELETE FROM ride_sessions;'
    );
  });

  it('先に積まれた書き込みが失敗しても、全件削除は実行する', async () => {
    const failed = enqueueRideLogMutation(() =>
      Promise.reject(new Error('db'))
    );
    await expect(failed).rejects.toThrow('db');
    await deleteAllRideLogs();
    expect(mockDb.execAsync).toHaveBeenLastCalledWith(
      'DELETE FROM ride_sessions;'
    );
  });

  it('期間に乗りはじめた乗車を、駅の並び付きで読み出す', async () => {
    const session = {
      id: 's1',
      startedAt: 1_000,
      endedAt: 5_000,
      lineId: 11,
      lineName: '中央線快速',
      lineColor: '#F15A22',
      trainTypeId: null,
      direction: 'INBOUND',
    };
    const row = (seq: number, kind: string) => ({
      sessionId: 's1',
      ...stop(seq),
      kind,
    });
    mockReads(
      [session],
      [
        row(0, 'arrived'),
        row(1, 'passed'),
        // このバージョンが知らない値の行は読み飛ばす
        row(2, 'unknown'),
        row(3, 'arrived'),
      ]
    );

    const result = await getRideSessionsStartedBetween(0, 10_000);

    const sessionQuery = mockDb.getAllAsync.mock.calls.find(([sql]) =>
      (sql as string).includes('FROM ride_sessions WHERE')
    );
    expect(sessionQuery?.[1]).toEqual([0, 10_000]);
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('s1');
    expect(result[0].stops.map((s) => [s.seq, s.kind])).toEqual([
      [0, 'arrived'],
      [1, 'passed'],
      [3, 'arrived'],
    ]);
    expect(result[0].stops[0]).not.toHaveProperty('sessionId');
  });

  it('経路の座標を読み戻し、壊れた値は経路が無いものとして扱う', async () => {
    mockReads(
      [
        {
          id: 's1',
          startedAt: 1_000,
          endedAt: 5_000,
          lineId: 11,
          lineName: null,
          lineColor: null,
          trainTypeId: null,
          direction: null,
        },
      ],
      [
        {
          sessionId: 's1',
          ...stop(0),
          latitude: 35.6812,
          longitude: 139.7671,
          pathFromPrevious: '[]',
        },
        {
          sessionId: 's1',
          ...stop(1),
          latitude: 35.6995,
          longitude: 139.765,
          pathFromPrevious: '[[35.6918,139.7709]]',
        },
        { sessionId: 's1', ...stop(2), pathFromPrevious: 'not json' },
        { sessionId: 's1', ...stop(3), pathFromPrevious: '[["a", 1]]' },
      ]
    );

    const [session] = await getRideSessionsStartedBetween(0, 10_000);

    expect(session.stops.map((s) => s.pathFromPrevious)).toEqual([
      [],
      [{ latitude: 35.6918, longitude: 139.7709 }],
      null,
      null,
    ]);
    expect(session.stops[1]).toMatchObject({
      latitude: 35.6995,
      longitude: 139.765,
    });
    expect(session.stops.map((s) => s.prefectureId)).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it('期間に乗車が無ければ駅は読みに行かない', async () => {
    mockReads([], []);
    const result = await getRideSessionsStartedBetween(0, 10_000);
    expect(result).toEqual([]);
    expect(
      mockDb.getAllAsync.mock.calls.filter(([sql]) =>
        (sql as string).includes('FROM ride_stops')
      )
    ).toHaveLength(0);
  });
  describe('hasRideLogs', () => {
    it('乗車が1件でもあれば true、無ければ false を返す', async () => {
      mockDb.getFirstAsync.mockResolvedValueOnce({ found: 1 });
      await expect(hasRideLogs()).resolves.toBe(true);
      mockDb.getFirstAsync.mockResolvedValueOnce(null);
      await expect(hasRideLogs()).resolves.toBe(false);
    });

    it('先に積まれた書き込みが終わってから読む', async () => {
      let finishWrite: () => void = () => {};
      const pendingWrite = enqueueRideLogMutation(
        () =>
          new Promise<void>((resolve) => {
            finishWrite = resolve;
          })
      );
      const check = hasRideLogs();
      await Promise.resolve();
      await Promise.resolve();
      expect(mockDb.getFirstAsync).not.toHaveBeenCalled();

      finishWrite();
      await pendingWrite;
      await check;
      expect(mockDb.getFirstAsync).toHaveBeenCalledWith(
        'SELECT 1 AS found FROM ride_sessions LIMIT 1'
      );
    });

    it('読み出しに失敗したら reject する', async () => {
      mockDb.getFirstAsync.mockRejectedValueOnce(new Error('db'));
      await expect(hasRideLogs()).rejects.toThrow('db');
    });
  });
});

it('駅番号の列を追加できなくても履歴の確認と全件削除ができ、次の読み込みで移行を再試行する', async () => {
  await jest.isolateModulesAsync(async () => {
    const db = jest.requireMock('expo-sqlite').__mockDb as typeof mockDb;
    const log = require('./rideLog') as typeof import('./rideLog');
    const alter = 'ALTER TABLE ride_stops ADD COLUMN stationNumber TEXT;';
    const columns = [
      'latitude',
      'longitude',
      'pathFromPrevious',
      'prefectureId',
      'etaMinutesFromPrevious',
      'lineSymbol',
    ];
    db.getAllAsync.mockImplementation(async (sql: string) =>
      sql.startsWith('PRAGMA') ? columns.map((name) => ({ name })) : []
    );
    db.getFirstAsync.mockResolvedValueOnce({ found: 1 });
    db.execAsync.mockImplementation(async (sql: string) => {
      if (sql === alter) throw new Error('migration failed');
    });
    await expect(log.ensureRideLogDbInitialized()).rejects.toThrow(
      'migration failed'
    );
    await expect(log.hasRideLogs()).resolves.toBe(true);
    await log.deleteAllRideLogs();
    const statements = db.execAsync.mock.calls.map(([sql]) => sql);
    expect(statements[0]).toBe('PRAGMA foreign_keys = ON;');
    expect(
      statements.find((sql) =>
        sql.includes('CREATE TABLE IF NOT EXISTS ride_stops')
      )
    ).toContain('REFERENCES ride_sessions(id) ON DELETE CASCADE');
    expect(statements.at(-1)).toBe('DELETE FROM ride_sessions;');
    expect(statements.filter((sql) => sql === alter)).toHaveLength(1);
    db.execAsync.mockResolvedValue(undefined);
    db.execAsync.mockClear();
    await expect(log.getRideSessionsStartedBetween(0, 100)).resolves.toEqual(
      []
    );
    expect(db.execAsync).toHaveBeenCalledWith(alter);
  });
});

it.each(['lineSymbol', 'stationNumber', 'lineSymbolShape'])(
  '%s 列を追加できなくても履歴の読み書きと削除ができ、復旧後は駅番号を保存する',
  async (column) => {
    await jest.isolateModulesAsync(async () => {
      const log = require('./rideLog') as typeof import('./rideLog');
      const { DatabaseSync } = require('node:sqlite');
      const sqlite = new DatabaseSync(':memory:');
      let fail = true;
      try {
        jest.requireMock('expo-sqlite').openDatabaseSync.mockReturnValueOnce({
          ...mockDb,
          execAsync: async (sql: string) => {
            if (fail && sql.includes(`ADD COLUMN ${column} TEXT`))
              throw new Error('migration failed');
            sqlite.exec(sql);
          },
          getFirstAsync: async (sql: string) => sqlite.prepare(sql).get(),
          getAllAsync: async (sql: string, params = []) =>
            sqlite.prepare(sql).all(...params),
          runAsync: async (sql: string, params: unknown[]) =>
            sqlite.prepare(sql).run(...params),
        });
        // テーブルを作成した後、駅番号の記録を始める前の構成に戻す。
        await log.hasRideLogs();
        sqlite.exec(`
        ALTER TABLE ride_stops DROP COLUMN lineSymbol;
        ALTER TABLE ride_stops DROP COLUMN stationNumber;
        ALTER TABLE ride_stops DROP COLUMN lineSymbolShape;
        INSERT INTO ride_sessions (id, startedAt, endedAt) VALUES ('old', 1, 2);
        INSERT INTO ride_stops (sessionId, seq, stationId, stationName, kind, distanceSource)
        VALUES ('old', 0, 1, '高崎', 'arrived', 'track');
      `);
        const read = () => log.getRideSessionsStartedBetween(0, 10000);
        const [old] = await read();
        expect(old.stops[0]).toMatchObject({
          stationName: '高崎',
          stationNumber: null,
        });
        await log.deleteAllRideLogs();
        expect(await log.hasRideLogs()).toBe(false);
        expect(sqlite.prepare('SELECT * FROM ride_stops').all()).toHaveLength(
          0
        );
        const numbering = {
          lineSymbol: 'JC',
          stationNumber: 'JC-01',
          lineSymbolShape: 'SQUARE',
        };
        await log.insertRideSession(
          {
            id: 'new',
            startedAt: 100,
            endedAt: 1000,
            lineId: 11,
            lineName: '中央線快速',
            lineColor: '#F15A22',
            trainTypeId: null,
            direction: null,
          },
          [stop(0, numbering), stop(1)]
        );
        await log.updateRideStopDeparture('new', 1, 1200);
        await log.appendRideStop('new', stop(2, numbering));
        await expect(log.appendRideStop('new', stop(2))).rejects.toThrow(
          'UNIQUE constraint failed'
        );
        const [ride] = await read();
        expect(ride.endedAt).toBe(2000);
        expect(ride.stops).toMatchObject([
          { seq: 0, stationName: '駅0', lineSymbol: null, stationNumber: null },
          { seq: 1, departedAt: 1200 },
          {
            seq: 2,
            stationName: '駅2',
            stationNumber: null,
            lineSymbolShape: null,
            distanceFromPrevious: 500,
          },
        ]);
        // 先行する書き込みの途中で読み込みが始まっても、列追加を割り込ませない。
        let finishWrite: () => void = () => {};
        const pending = log.enqueueRideLogMutation(
          () =>
            new Promise<void>((resolve) => {
              finishWrite = resolve;
            })
        );
        fail = false;
        const reading = read();
        await new Promise((resolve) => setImmediate(resolve));
        const addedColumn = () =>
          sqlite
            .prepare(
              "SELECT 1 FROM pragma_table_info('ride_stops') WHERE name = ?"
            )
            .get(column);
        expect(addedColumn()).toBeUndefined();
        finishWrite();
        await pending;
        await reading;
        expect(addedColumn()).toBeDefined();
        await log.appendRideStop('new', stop(3, numbering));
        const [recovered] = await read();
        expect(recovered.stops[2].stationNumber).toBeNull();
        expect(recovered.stops[3]).toMatchObject(numbering);
      } finally {
        sqlite.close();
      }
    });
  }
);

it('既存の必須列の追加に失敗したら読み書きを中止してエラーを返す', async () => {
  await jest.isolateModulesAsync(async () => {
    const db = jest.requireMock('expo-sqlite').__mockDb as typeof mockDb;
    const log = require('./rideLog') as typeof import('./rideLog');
    db.getAllAsync.mockResolvedValue([]);
    db.execAsync.mockImplementation(async (sql: string) => {
      if (sql.includes('ADD COLUMN latitude'))
        throw new Error('required column');
    });
    await expect(log.getRideSessionsStartedBetween(0, 100)).rejects.toThrow(
      'required column'
    );
    await expect(log.appendRideStop('s', stop(1))).rejects.toThrow(
      'required column'
    );
    expect(db.runAsync).not.toHaveBeenCalled();
  });
});
