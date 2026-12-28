export default () => {
  const hits = [];
  for (let m = 0; m < 64; m++) {
    const [A, B, C, D, E, F] = [0, 1, 2, 3, 4, 5].map((i) => !!(m & (1 << i))), knaves = [A, B, C, D, E, F].filter((x) => !x).length;
    const say = [knaves === 2, C !== E, !F || A, !B || !D, (A + B + D) % 2 === 1, !C && !E];
    if ([A, B, C, D, E, F].every((x, i) => x === say[i])) hits.push([...'ABCDEF'].filter((_, i) => m & (1 << i)).join(','));
  }
  if (hits.length !== 1) throw new Error(`${hits.length} solutions: ${hits.join(' | ')}`);
  return hits[0];
};
