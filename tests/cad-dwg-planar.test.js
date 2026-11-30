import test from 'node:test';
import assert from 'node:assert/strict';
import { planarDwgProfile } from '../src/cad/dwg-planar.js';
function extrusion({ mismatch = false, skew = false } = {}) {
    const records = [['straight-curve']];
    const add = r => records.push(r)-1;
    const vertex = p => add(['vertex',add(['point',null,null,null,p])]);
    const edge = (a,b) => add(['edge',null,null,null,a,0,b,1,null,0]);
    const corners = [[0,0],[7,0],[7,4],[0,4]];
    const bottom = corners.map(p=>vertex([...p,0]));
    const top = corners.map(([x,y],i)=>vertex([x+(mismatch&&i===0?1:0),y,3]));
    for(let i=0;i<4;i++){
        const j=(i+1)%4;
        edge(bottom[i],bottom[j]); edge(top[i],top[j]); edge(bottom[i],top[skew?j:i]);
    }
    for(const z of [0,3]) {
        const v = vertex([4,2,z]);
        const curve = add(['ellipse-curve',null,null,null,[3,2,z],[0,0,1],[1,0,0],1]);
        add(['edge',null,null,null,v,-Math.PI,v,Math.PI,null,curve]);
    }
    return records;
}
test('projects paired planar extrusion edges and analytic circles without tessellation',()=>{
    const circles=[{x:13,y:22,radius:1}];
    const out=planarDwgProfile(extrusion(),circles,10,20);
    assert.equal(out.filter(e=>e.type==='line').length,4);
    assert.deepEqual(out.find(e=>e.type==='circle'),{type:'circle',layer:'0',center:{x:13,y:22},radius:1});
    assert.deepEqual(planarDwgProfile(extrusion({skew:true}),circles,10,20),[]);
    assert.deepEqual(planarDwgProfile(extrusion({mismatch:true}),circles,10,20),[]);
    assert.deepEqual(planarDwgProfile(extrusion(),[],10,20),[]);
});
