import test from 'node:test';
import assert from 'node:assert/strict';
import { capsule, polygon, splitPath } from '../../src/canvas/stroke/cut.ts';

const p = (x,y=0) => ({x,y,t:x,pressure:.5});
const xs = parts => parts.map(s=>s.points.map(q=>q.x));
test('sparse line crosses a circle without densifying or losing timing',()=>{
  const parts=splitPath([p(-1e6),p(1e6)],capsule(p(0),p(0),5));
  assert.deepEqual(xs(parts),[[-1e6,-5],[-5,5],[5,1e6]]);
  assert.deepEqual(parts.map(s=>s.inside),[false,true,false]);
  assert.ok(Math.abs(parts[1].points[0].t+5)<1e-8);
});
test('fast sweep covers the gap between pointer samples and both end caps',()=>{
  const sweep=capsule(p(0,-10),p(0,10),3);
  assert.deepEqual(xs(splitPath([p(-6),p(6)],sweep)),[[-6,-3],[-3,3],[3,6]]);
  assert.equal(sweep.contains(p(0,12)),true);
  assert.equal(sweep.contains(p(0,-14)),false);
  assert.deepEqual(xs(splitPath([p(-5),p(0),p(5)],sweep)),[[-5,-3],[-3,0,3],[3,5]]);
});
test('miss, tangency, repeated points and dots preserve original data',()=>{
  const circle=capsule(p(0),p(0),5);
  for(const path of [[p(-10,5),p(10,5)],[p(9),p(9)],[p(7)]]) {
    const [part]=splitPath(path,circle);
    assert.equal(part.points,path);
    assert.equal(part.inside,false);
  }
  assert.equal(splitPath([p(0)],circle)[0].inside,true);
});
test('concave lasso splits several intervals even without input points inside',()=>{
  const region=polygon([p(1,-2),p(3,-2),p(3,1),p(7,1),p(7,-2),p(9,-2),p(9,2),p(1,2)]);
  const pieces=splitPath([p(0),p(10)],region);
  assert.deepEqual(xs(pieces),[[0,1],[1,3],[3,7],[7,9],[9,10]]);
  assert.deepEqual(pieces.map(s=>s.offset),[0,1,3,7,9]);
});

import { smoothPen, canStraighten } from '../../src/canvas/stroke/pen.ts';
test('pen preserves corners, endpoints and disabled smoothing',()=>{
  const path=[p(0),p(4),p(4,4)];
  assert.deepEqual(smoothPen(path,100,1),path);
  assert.equal(smoothPen(path,0,1),path);
  const mid=smoothPen([p(0),p(10,2),p(20)],100,4)[1];
  assert.ok(mid.y>=1.8 && mid.y<2);
});
test('hold straightens long near-lines only',()=>{
  assert.equal(canStraighten([p(0),p(20,1),p(40)],1),true);
  assert.equal(canStraighten([p(0),p(5,1),p(10)],1),false);
  assert.equal(canStraighten([p(0),p(40,40),p(80)],1),false);
  assert.equal(canStraighten([p(0),p(80),p(0)],1),false);
});
