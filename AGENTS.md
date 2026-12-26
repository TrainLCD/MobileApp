# Repository Guidelines

How automation agents work on the TrainLCD mobile app. Instruction priority: repository owners & maintainers → latest task prompt → this handbook → other documentation. Raise conflicts when you see them.

## Operating Principles

- **Never discard user work.** See [Version Control (Git)](#version-control-git).
- **Stay inside what was approved.** Keep changes within the requested scope. A request to create a PR authorizes the necessary topic branch, local commits, publication of those commits, and PR metadata. Choose routine wording and names from the requested change. Propose unrelated changes separately.
- **Do not invent product requirements.** Implement the requested behavior across the supported targets. Do not independently add restrictions, change defaults, exclude builds or platforms, or substitute a comparison or staged rollout for the requested behavior. If a material choice is unresolved, explain its impact and ask before implementing it. Routine implementation details remain yours to decide.
- **Do not ask for the same approval twice.** Authorization persists across turns, retries, and tool changes. Before any confirmation required by a skill, check the conversation for existing authorization; if it covers the action, proceed. This rule overrides repeated approval gates in `.claude/skills/`, including `create-pr`. Ask only for a material scope change, a destructive action not already authorized, or genuinely unresolved intent. A PR request alone does not authorize merging or deployment.
- **Find out why existing code is there before changing it.** For any constant, threshold, guard, or branch you change, read its comment, `git blame` it, and read the introducing commit and PR. State which past decision your change narrows, widens, or reverses. Values introduced together in one fix (a filter and its escape hatch, a cap and its fallback) move together. Derive a new value from the widest case the code path can observe, and check what feeds the condition: `stationState.station` is the last *arrived* station, so a subway branch keeps running through a through-service on another operator's line.
- **Check that what a branch points at really exists.** Before changing a platform branch, feature gate, or guidance copy, confirm its target exists on each platform. When one side of a platform pair is removed, re-validate the side you keep. Copy that names a device setting, screen, or menu path is a factual claim about that platform.
- **A failing existing test is evidence against your change.** Fix the change, not the test. Relax or rewrite the test only when the user has agreed to drop that guarantee. When both are worth keeping, narrow the change and add a regression test that pins the value you chose.
- **Split shared state when you split what it describes.** When you add a second reference, cache, counter, or flag beside an existing one, decide for each piece of existing state which side owns it. Read your diff twice: once for whether it does what you intended, once for what it breaks.
- **Fix the defects you find in your own proposal before proposing it.** If the fix needs a trade-off only the user can decide, present the options with a recommendation.
- **Ask instead of guessing intent.** If a review comment can be read two ways and you are about to change code or text because of it, ask which reading is meant first.
- **Prefer correctness and performance over speed.** Consider edge cases and hot paths.

## Workflow

- Validate with `npm run lint`, `npm test`, and `npm run typecheck` as needed, and summarize the results.
- When behavior changes, update tests and docs (README, docs/, inline comments) in the same change set.

### Commit and push gate

- Before every commit or push that contains code changes, run `npm run lint` and the relevant unit tests, and confirm both succeed. Run `npm test` when you cannot narrow the scope with confidence.
- If either fails, do not commit or push. Fix it and rerun, or report the blocker.
- CI after a push is not a substitute for local validation.

### Publishing gate

docs/・README・PR のタイトルと本文・レビュー返信・issue（他リポジトリのものを含む）は、投稿した時点で取り消せない公開物になる。リポジトリは公開されていて、書いた内容は作者の設計判断として読まれる。

- 書いてよいのは、リポジトリのコードと設定、実際に取得した一次情報（原文・仕様書）、メンテナの回答のいずれかに辿れる内容だけ。記憶から書いた製品仕様・ストアの審査要件・条文の要旨は、原文を当たるまで書かない。引用・日付・条文は要約でなく原文から取る。
- 自分たちのアプリ・基盤・ポリシーについて「未確認」「〜かもしれない」と書かない。ソースで確定できることは読んで確定させ、できないことは書かずにタスクスレッドで聞く。答えを待っている間は、その答えに依存する記述を公開しない。
- コードから言えること（「ルータに定義が無い」）と運用の結果（「リクエストが届いていない」）を混同しない。確かめた方だけを書く。
- サーバの設置場所やネットワーク構成は、公開済みのプライバシーポリシーと同じ粒度に留める。
- レビューボットの指摘は、コードや原文で裏を取ってから従う。違う対応を採るなら理由を返信に書く。
- 公開済みの文に誤りを見つけたら、どの記述が・なぜ問題で・どう直すかをタスクスレッドで報告する。訂正の push・編集・投稿は、メンテナの指示を得てから行う。

### 日本語の文体

日本語で書く公開物が対象。英語の構文をそのまま移した文にしない。本文の説明文は敬体（です・ます）で統一する。Issueタイトルは下記「Required issue linkage」に従い、課題・要望を簡潔に表す。本文の敬体ルールをIssueタイトルへ機械的に適用しない。

- 一文一義で切る。読点が3つを超えたら分割を検討する。
- 無生物を主語にしない。「この変更が効く前提は確定していない」ではなく、何が起きるかを人や物事の動きで書く。
- 「効く」「回す」「刺さる」「見る」のような多義的な動詞を避け、何が起きるのかを書く。
- 「〜の可否の判断」のようにサ変名詞を重ねず、動詞で書く。
- 「つまり」「ただし」「なお」を段落ごとに置かない。括弧の中で3つ以上列挙しない。

```text
Before: つまり要求精度は失敗理由になりません（粗い値でも返る）。地下で fix 自体が
        取れない間は "timely manner" に該当せずエラーになり、補完測位は毎回失敗して
        10秒後にまた同じことを繰り返します。

After:  精度が足りないことは失敗の理由になりません。粗い値でも返してくれます。
        問題は fix そのものが取れないときで、地下ではこれに当たってエラーになります。
        補完測位は10秒おきに同じことを繰り返すだけです。
```

## Repository Map

- `src/`: Expo React Native app (`components/`, `screens/`, `hooks/`, `store/`, `stacks/`, `lib/`, `providers/`, `config/`, `constants/`, `utils/`, `translation.ts`, `lineSymbolImage.ts`).
- `@types/`, `src/__mocks__/`, `src/__fixtures__/`: typings, mocks, fixtures.
- `assets/`: media. `assets/gpx/` holds developer-only GPX fixtures that app code does not `require()`.
- `docs/`: documentation, changelog, incident notes. `utils/`: developer scripts such as GraphQL codegen config. `android/`, `ios/`: native projects.
- The Cloudflare Workers backend (TTS, session issuance, feedback triage, review notifiers, AI destination agent) lives in [TrainLCD/functions](https://github.com/TrainLCD/functions). The GraphQL API used by `src/lib/gql.ts` is [TrainLCD/StationAPI](https://github.com/TrainLCD/StationAPI); schema and resolver changes go there. [TrainLCD/BFF](https://github.com/TrainLCD/BFF) is archived; do not send anyone there.

## Tooling & Commands

- Node.js 26.x (`.nvmrc`) and npm 11 or later (`engines` in `package.json`). Keep `node-version` in `.github/workflows/` on the same Node major, or `npm ci` can fail on a runner with an older npm.
- Run `npm install` when dependencies change; do not re-lock packages unless asked.
- `npm run start` (Expo Dev Client), `npm run android` / `npm run ios` (native builds), `npm run web`.
- `npm run lint` (Biome), `npm run format`, `npm test` (Jest in UTC; `-- --updateSnapshot` for intentional snapshot changes), `npm run typecheck`.
- `npm run gql:codegen` after GraphQL document or schema changes; it needs `GQL_API_URL` in `.env.local`.
- Use `expo start --clear` only when debugging build failures, and say that you did.

## Coding Style

- `.editorconfig`: UTF-8, two spaces, single quotes, ES5 trailing commas. Biome is authoritative; use `// biome-ignore` only with an inline reason.
- Naming: components PascalCase, hooks `use*`, Jotai atoms in `store/atoms/*.ts`, GraphQL operations `FeatureVerbQuery`.
- Comments explain intent or non-obvious constraints, not mechanics. Co-locate styles and constants with their consumers; share cross-cutting helpers via `src/utils/`.
- Jotai state lives in field-level atoms (`arrivedAtom`, `headerStateAtom`, …); subscribe to those. The default-exported `stationState` / `navigationState` / `lineState` are write-compatible facades that re-render on every field change. See `docs/state-management.md`.
- Hooks that subscribe to high-frequency atoms (`locationAtom` updates every second while riding) must not run in a screen body. Host each in its own renderless `Fx*` component (`MainScreenEffects` in `src/screens/Main.tsx`, `PermittedLayoutEffects` in `src/components/Permitted.tsx`), and gate platform- or setting-specific ones by mounting their host conditionally (`FxTTS`, `FxUpdateLiveActivities`). Subscribe to narrow derived atoms such as `pictureInPictureEnabledAtom` / `pictureInPictureActiveAtom` rather than the whole object.
- StrictMode re-runs effects in development, so mount-time effects must be repeatable. Never call the unkeyed `showDialog` from `useEffect` or async work it starts; use `showDialogWhilePresenting` from `src/utils/dialogPresentation.ts`. Event handlers such as `onPress` may call `showDialog` directly. An effect that writes shared state in cleanup must correspond to a real lifecycle event (e.g., navigation `beforeRemove`).

### Text rendering

- Use `src/components/Typography.tsx` for application text. Do not import or render React Native's `Text` directly in screens or other UI components, including aliases such as `RNText` or namespace access such as `ReactNative.Text`. This keeps font selection, theme colors, and font-scaling behavior centralized.
- For animated text, use `src/components/AnimatedTypography.tsx` or create the animated component from `Typography`; do not use `Animated.Text` directly.
- React Native's `Text` is allowed inside `src/components/Typography.tsx` as its underlying primitive. Any other unavoidable exception must explain in an adjacent comment why `Typography` cannot meet the requirement; styling convenience alone is not an exception.
- Type-only imports such as `TextProps`, `TextStyle`, and `TextInstance` remain allowed. When adding or modifying text UI, follow this rule; do not copy existing direct `Text` usage.
- `npm run lint` enforces the import restriction with Biome's `noRestrictedImports`. Use named imports from `react-native`; namespace/default imports, `require`, and dynamic imports are restricted to prevent bypassing the `Text` restriction.
- `scripts/lint-animated-text.mjs` also runs during `npm run lint`. It rejects `Animated.Text` from React Native and Reanimated, including import aliases, literal bracket access, and variable destructuring. Use `AnimatedTypography` instead. This check excludes test harnesses (`*.test.ts(x)` / `*.test.js(x)`) and `__mocks__`; it does not support `biome-ignore` suppressions.
- The lint exceptions are `Typography.tsx` (the underlying primitive) and `*.test.ts(x)` (test harnesses, native-node assertions, and mocks). Application UI remains subject to the rule even when tested. Other unavoidable exceptions require a narrowly scoped `biome-ignore lint/style/noRestrictedImports` with a reason; `src/index.tsx` uses one to configure native `Text` defaults globally.

### Markdown (docs/, README, .claude/skills/\*\*/SKILL.md)

`markdownlint-cli2` 準拠（CodeRabbit も同ルールで指摘する）。

- MD040: フェンスには言語を付ける（平文・図は `text`、シェルは `bash`、差分は `diff`、テンプレは `markdown`、データは `json` / `yaml`）。
- MD038: インラインコードの内側の先頭・末尾に空白を入れない。
- MD031 / MD032: フェンスとリストの前後に空行を入れる。
- MD029: 順序リストの番号付けはファイル内で統一する。
- MD033: HTML タグを使わない。`<details><summary>` と表セル内の `<br>` のみ可。

## Testing

- Global setup: `jest.setup.js`, `src/setupTests.ts`. Co-locate tests as `.test.ts(x)`. Reuse helpers in `src/utils/test/` and fixtures in `src/__fixtures__/`; extend `src/test/e2e.ts` for integration flows.
- Mock network and backend layers with `jest.mock` and call `jest.clearAllMocks()` in `afterEach`.
- Document skipped tests with a TODO and the reason.

## Version Control (Git)

- **Preserve uncommitted work.** Never run `git reset --hard`, `git clean -fd`, or a bare `git restore .` / `git checkout -- .` on your own initiative. To set work aside, use a temporary WIP commit rather than `git stash`; the stash stack is shared with every worktree.
- **Stage deliberately.** Read `git status` and `git add <path>...`; do not use `git add -A`.
- **Do not rewrite published history.** `git push --force` is prohibited. If a push is rejected, `git fetch` and re-examine. `--force-with-lease` only on a topic branch you own, with the user's explicit approval of that push.
- **Recovery** uses `git reflog` plus a rescue branch (`git branch <rescue> <sha>`). It reaches committed history only. Show the user the entry you intend to move to and get approval before rewinding anything.
- **Release tags are annotated** (`git tag -a`), matching the release workflow. See `.claude/skills/publish-release/SKILL.md`.
- **Publish application code through a local commit and a PR.** Prefer Git push. If Git transport or authentication is unavailable but an authorized GitHub connector works, publish the exact locally committed, validated file tree through that connector to a topic branch and create the requested PR without asking again. Verify the remote tree matches the local tree. Inspect the remote ref before updating it; never overwrite concurrent changes or write application code directly to `dev`, `master`, or `canary`. Tool fallback does not bypass access controls or rejected approvals.
- **PR-screenshot assets through the GitHub API** follow `.claude/skills/create-pr/SKILL.md`: use only the orphan branch `assets/pr-screenshots`, never include application code or merge it into `dev` or `master`, and keep published paths content-addressed and immutable. Confirm authorization before publishing assets; reuse existing authorization when it already covers the specific assets.

## Commit & Pull Request Protocol

- git-flow: `feature/*`, `fix/*`, `release/*` from `origin/dev`; `hotfix/*` from `origin/master`. No tool-specific prefixes such as `agent/*`. Branch with `git switch -c <name> origin/<base>`.
- Commit messages are single Japanese sentences (e.g., `テレメトリー送信機をリファクタリングしてnull状態を回避`); prefix production hot fixes with `Hotfix:`. Keep commits logically scoped.
- PRs follow `.github/pull_request_template.md` without adding or removing sections, open as ready for review (Draft only on request), and are assigned to `@TinyKitten`.
- PR bodies include purpose and key changes, regression risk and mitigation, commands run locally, linked issues, and visual evidence for UI changes. Label each image with its source: a device name (e.g., Pixel 8), React Native Web, or an explicit note that it is a mockup and not a rendering of the implementation. With no image, state why.
- Mockups of existing UI are read as the spec. For anything that varies by line, theme, or train type (numbering shape, palette, train-type badge, pass/stop treatment), trace what decides it and use the value for the depicted case. Numbering shape comes from the API's `lineSymbolShape`; `src/__fixtures__/station.ts` lists the pairs (JR East `JA` / `JB` / `JC` / `JO` / `JS` / `JY` are `SQUARE`; Tokyo Metro and Toei are `ROUND`). If you cannot confirm a value, depict a case without that element.
- Canary promotion PRs may be merged once required CI passes and the PR is mergeable.
- If CI fails, pause reviews until you add root-cause notes and reproduction steps, or open an issue for infrastructure problems.
- **Keep PR metadata in sync with the branch state.** After pushing to an open PR, refresh the body (`変更の種類`, `変更内容`, test results) while preserving human-written prose unless the change invalidates it. If the title no longer covers the scope, propose a new one and apply it with `gh pr edit --title` after approval.

### Required issue linkage

- Every PR must reference at least one issue for the same work in its `関連Issue` section. This applies to documentation, dependency updates, and release/canary PRs as well as code and data changes.
- Before creating a PR, search existing issues by the problem, requested behavior, and affected component. Read candidate issues and reuse an issue for the same work, including one in another repository; do not create a duplicate merely to obtain an issue number.
- If no issue covers the work, create one before opening the PR. Describe the problem or purpose, scope, and acceptance criteria, and assign it to `@TinyKitten`.
- **Distinguish issue titles from PR titles.** An issue title states the problem, desired outcome, or investigation topic; a PR title describes the proposed change. Do not copy a PR's change declaration into an issue title or apply body-prose politeness rules to it. For Japanese issue titles, use concise wording such as `方面表示が欠落する` (problem), `バス路線一覧の方面表示の復元` (request), or `路線と運行系統の対応関係の調査` (investigation), rather than `方面表示を復元します`. That change declaration is suitable for the PR title. Judge the title by its meaning, not a mechanical suffix ban, and preserve an explicitly supplied user title. This applies to every issue-creation path, including PR, release/canary, and sync workflows.
- Use `Closes #123` when the PR completes the issue, or `Refs #123` for partial work or a reference that must stay open. For cross-repository issues, use `Closes TrainLCD/Repository#123` or `Refs TrainLCD/Repository#123`. Check the issue's remaining scope before choosing a closing keyword.
- Do not leave the section empty, retain only its template comment, or write "none" because the request came from chat. Verify the referenced issue exists and matches the PR before publishing or updating the PR.
- This requirement takes precedence over any optional `related_issue` input or empty-issue fallback in PR creation instructions. Release/canary PRs may reuse the issues covered by their changes; do not close unfinished issues just to satisfy this rule.

## Security & Incidents

- Secrets and endpoints go in `.env.local` (template: `.env.example`); code reads API URLs from environment variables (`src/lib/gql.ts`). Never commit credentials, tokens, or endpoint URLs, including in docs. Protect Expo credentials with 2FA.
- After dependency upgrades or Expo SDK migrations, run `expo-doctor`, `npm run lint`, `npm test`, `npm run typecheck`, and record the results in `docs/changelog.md`.
- Open an issue with reproduction steps for regressions or flaky tests. After incidents or hot fixes, append learnings to `docs/changelog.md`.

## Investigate Before Design, Issue Creation, and Implementation

- **Complete the investigation before drafting a design, drafting or revising an issue, or editing application code.** Apply the same standard at every stage. Read the relevant specifications, implementation, tests, and the commits, PRs, or issues that explain earlier decisions. Record the requested outcome, existing behavior and its evidence, dependencies, expected impact, and a concrete validation plan in the task discussion. Carry the relevant findings into the proposal or issue and the full record into the PR. Do not defer the investigation to implementation or review.
- **Follow the data across repository boundaries.** Inspect both sides of each affected interface and trace how existing consumers store, retrieve, aggregate, and use the data. Check field meanings, types, units, timing, and missing values. Verify how changes could affect existing clients, reports, and tests.
- **Justify additions against the existing design.** Distinguish what already exists, what can be derived, and what requires new data or behavior. Evaluate reuse and extension before proposing a new field, event, API, or component. Cite the evidence for the remaining gap and explain why the proposed addition is needed. Resolve assumptions that affect the design before relying on them in a proposal or issue.
- **Trace the complete data flow.** Follow producers through callers, indirect consumers, shared state and caches to displayed output or external effects. Check cache keys and ordering, prefetch versus on-demand requests, and what happens after user actions, retries, or failures. A missing prop or a single unused reference does not prove that data is unused. Treat similar UI or API paths separately until their dependencies are verified.
- **Define the impact and tests first.** Identify what will change and what must remain unchanged for normal cases, boundaries, empty or missing data, and failures. Map each preservation claim to a specific test or inspection. For performance work, distinguish fewer requests or smaller payloads from measured latency; do not promise a speedup without measurement.
- **Resolve material unknowns before dependent changes.** Investigate facts available in the repository or connected sources instead of asking the user to do that work. If intended behavior remains ambiguous, explain the evidence and concrete alternatives, then ask before implementing the dependent change. Continue independent investigation. Do not treat agent-written issues or review suggestions as authorization to change behavior.
- **Preserve the approved contract.** Do not hide missing data by dropping items, or change filters, search criteria, ordering, selection priorities, fallbacks, or error behavior without authorization. Do not weaken existing tests to make a new implementation pass. Reuse prior authorization rather than asking again for the same scope.
- **Report evidence precisely.** Separate planned checks from completed checks and automated tests from real UI or deployed-service verification. Do not call behavior unchanged, data unused, or a fix verified until the relevant path has been checked. State any remaining validation limits in the PR.

For this app, trace GraphQL fields through atoms and hooks to both the initial card and the post-tap screens. Check rail and bus paths, iOS and Android where applicable, and the correspondence between line IDs and cached station arrays.

## PR 提出前のローカルレビュー

通常の PR では、提出前にコーディングエージェントがローカルの作業ツリーでベースブランチとの全差分をレビューします。人・Bot・エージェントによる提出、ドラフト、依存更新も対象です。自動作成元で実行できない場合は、担当者がレビューを手配します。

`create-canary-pr` のカナリア昇格 PR と `create-release-pr` の本番リリース PR では、明示的に依頼された場合のみローカルレビューを実施します。省略する場合は、PR 本文のレビュー記録も不要です。

レビューを実施する場合は、要修正の指摘を解消し、最終差分を再レビューしてから提出します。新しいコミットを push した場合やベースブランチを変更した場合は再レビューし、本文の記録を更新します。テストや GitHub 上のレビューは別途、既存の要件に従います。

PR 本文には確認内容と指摘への対応を記載し、次の形式の行を1つ添えます。SHA には `git rev-parse HEAD` の完全な値を使います。

```text
Local-Agent-Review: PASS <head SHA> <base branch> by <agent name>
```
