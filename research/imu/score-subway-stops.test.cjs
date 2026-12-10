const assert = require('node:assert/strict');
const test = require('node:test');
const { scoreStops } = require('./score-subway-stops.cjs');

const ride = {
  labels: [[10000,'actual_arrival',1],[30000,'actual_departure',1]],
  events: [[0,'motion'],[40000,'motion']],
};
function score(arrival,departure,extra=[]) {
  const changes=[{ms:arrival,station:1,arrived:true,cause:'motion'}, ...extra,
    {ms:departure,station:1,arrived:false,cause:'motion'}];
  return scoreStops(ride,changes,[{atMs:arrival,stationId:1},{atMs:departure,stationId:null}])[0].results[0];
}
test('accepts both inclusive boundaries and rejects one millisecond outside',()=>{
  for(const a of [7000,13000])for(const d of [27000,33000])assert.equal(score(a,d).pass,true);
  for(const [a,d] of [[6999,30000],[13001,30000],[10000,26999],[10000,33001]])assert.equal(score(a,d).pass,false);
});
test('rejects a different station even when the train returns in the same dwell',()=>{
  assert.equal(score(10000,30000,[{ms:18000,station:2,arrived:true},{ms:19000,station:1,arrived:true}]).pass,false);
});
test('a manual correction cannot complete or manufacture a matched visit',()=>{
  const corrected={...ride,events:[[12000,'correction'],[40000,'motion']]};
  assert.deepEqual(scoreStops(corrected,[],[]).map(s=>s.results),[[],[]]);
  assert.equal(scoreStops(ride,[{ms:10000,station:1,arrived:true,cause:'correction'},{ms:30000,station:1,arrived:false}],[])[0].results[0].pass,false);
});
