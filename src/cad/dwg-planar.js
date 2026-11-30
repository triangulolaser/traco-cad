// Accept only an extrusion whose two XY edge profiles match.
export function planarDwgProfile(records, circles, dx, dy) {
    const planes = new Map(), vertical = [];
    const scalar = n => Math.round(n * 1e7) / 1e7;
    const key = p => [scalar(p[0]), scalar(p[1])].join(',');
    const plane = p => scalar(p[2]);
    const layer = '0';
    const add = (z, id, entity) => {
        if (!planes.has(z)) planes.set(z, new Map());
        planes.get(z).set(id, entity);
    };
    const point = id => {
        const vertex = records[id];
        const p = vertex?.[0] === 'vertex' && records[vertex.at(-1)];
        return p?.[0] === 'point' && Array.isArray(p[4]) && p[4].every(Number.isFinite) && p[4];
    };
    for (const edge of records) {
        if (edge[0] !== 'edge') continue;
        const curve = records[edge[9]];
        const a = point(edge[4]), b = point(edge[6]);
        if (!a || !b || !curve) return [];
        if (curve[0] === 'straight-curve') {
            const ka = key(a), kb = key(b), za = plane(a), zb = plane(b);
            if (za !== zb) {
                if (ka !== kb) return [];
                vertical.push([za, zb, ka]);
            } else if (ka !== kb) {
                const [u,v] = [ka,kb].sort();
                add(za, 'l:'+u+':'+v, {type:'line', layer,
                    start:{x:a[0]+dx,y:a[1]+dy},end:{x:b[0]+dx,y:b[1]+dy}});
            } else return [];
        } else if (curve[0] === 'ellipse-curve' && Array.isArray(curve[4]) &&
            edge[4] === edge[6] && Math.abs(Math.abs(edge[7]-edge[5])-2*Math.PI)<1e-7 &&
            curve[7] === 1 && Math.hypot(curve[5]?.[0],curve[5]?.[1]) < 1e-7) {
            const [x,y,z] = curve[4], radius = Math.hypot(...curve[6]);
            const c = circles.find(c => Math.hypot(c.x-x-dx,c.y-y-dy)<1e-7 && Math.abs(c.radius-radius)<1e-7);
            if (!c || plane(a) !== scalar(z)) return [];
            add(scalar(z), 'c:'+key([x,y])+':'+scalar(radius), {type:'circle',layer,center:{x:c.x,y:c.y},radius:c.radius});
        } else return [];
    }
    if (planes.size !== 2 || !vertical.length) return [];
    const [[za,a],[zb,b]] = [...planes.entries()];
    if (a.size !== b.size || [...a.keys()].some(k => !b.has(k))) return [];
    if (vertical.some(([u,v])=>!((u===za&&v===zb)||(u===zb&&v===za)))) return [];
    const degrees = new Map();
    for (const id of a.keys()) if (id.startsWith('l:')) {
        for (const p of id.slice(2).split(':')) degrees.set(p, (degrees.get(p)??0)+1);
    }
    if (!degrees.size || [...degrees.values()].some(n=>n!==2) || vertical.some(([, ,p])=>!degrees.has(p))) return [];
    return [...a.values()];
}
