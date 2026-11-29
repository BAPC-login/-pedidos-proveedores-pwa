import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {businessDate,businessDateWindow} from '../worker/src/api/analytics-v40.js';

assert.equal(businessDate('2026-11-29T00:50:00Z'),'2026-11-28');
assert.deepEqual(businessDateWindow('2026-11-28','2026-11-28'),{start:'2026-11-28T03:00:00.000Z',end:'2026-11-29T03:00:00.000Z'});
assert.deepEqual(businessDateWindow('2026-07-10','2026-07-10'),{start:'2026-07-10T04:00:00.000Z',end:'2026-07-11T04:00:00.000Z'});
// Verify actual SQL selection, including UTC midnight, and DST boundary days.
const db=new DatabaseSync(':memory:');
db.exec('CREATE TABLE sample(ts TEXT)');
for(const stamp of ['2026-11-28T02:59:59.999Z','2026-11-28T03:00:00.000Z','2026-11-29T00:50:00.000Z','2026-11-29T03:00:00.000Z'])db.prepare('INSERT INTO sample VALUES (?)').run(stamp);
const range=businessDateWindow('2026-11-28','2026-11-28');
assert.deepEqual(db.prepare('SELECT ts FROM sample WHERE julianday(ts)>=julianday(?) AND julianday(ts)<julianday(?) ORDER BY ts').all(range.start,range.end).map(x=>x.ts),['2026-11-28T03:00:00.000Z','2026-11-29T00:50:00.000Z']);
for(const day of ['2026-04-04','2026-04-05','2026-09-05','2026-09-06','2026-09-07']){
 const {start,end}=businessDateWindow(day,day);
 assert.equal(businessDate(start),day);
 assert.equal(businessDate(Date.parse(end)-1),day);
 assert.notEqual(businessDate(Date.parse(start)-1),day);
 assert.notEqual(businessDate(end),day);
}
db.close();
console.log('Business date analytics regression: PASS');
