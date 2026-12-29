const LAYOUT_FRAMES = 60;

export function laidOutScript(width: number, height: number) {
  return `new Promise((done) => {
    let frames = 0;
    const check = () => {
      const ratio = devicePixelRatio;
      const fits = Math.abs(innerWidth * ratio - ${width}) <= ratio + 1 && Math.abs(innerHeight * ratio - ${height}) <= ratio + 1;
      if (fits || ++frames > ${LAYOUT_FRAMES}) requestAnimationFrame(() => done(true));
      else requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  })`;
}
