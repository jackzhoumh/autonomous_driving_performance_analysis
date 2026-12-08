import assert from 'node:assert/strict';

const chartViewports = [[1280, 720], [1440, 1000], [1920, 1080], [2560, 1080], [390, 844]];

/** Measure the chart and its own navigation after responsive layout has settled. */
export async function checkChartSizes(page, id, viewports = chartViewports) {
  const chart = page.locator('#' + id);
  const fullscreen = page.locator('button[data-chart-action="fullscreen"][aria-controls="' + id + '"]');
  const original = page.viewportSize();
  const scroll = await page.evaluate(() => window.scrollY);
  const measurements = [];
  try {
    for (const expanded of [false, true]) {
      if (expanded) await fullscreen.click();
      for (const [width, height] of viewports) {
        await page.setViewportSize({width, height});
        const size = await chart.evaluate(async svg => {
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const nav = document.getElementById('analysisNavigation').getBoundingClientRect();
          const frame = svg.parentElement.getBoundingClientRect();
          const plot = svg.getBoundingClientRect();
          return {
            expanded: svg.parentElement.classList.contains('is-fullscreen'),
            available: innerHeight - nav.height, frameHeight: frame.height, plotHeight: plot.height,
            plotWidth: plot.width, frameWidth: frame.width, topGap: frame.top - nav.bottom,
            bottomGap: innerHeight - frame.bottom, overflowX: document.documentElement.scrollWidth - innerWidth,
          };
        });
        const label = id + ' ' + width + '×' + height + ' ' + JSON.stringify(size);
        assert.equal(size.expanded, expanded, label);
        assert.equal(size.overflowX, 0, label);
        assert(size.plotWidth > 0 && size.plotWidth <= width + 1 && size.plotHeight > 0, label);
        assert(size.plotHeight <= size.available + 1 && size.frameHeight <= size.available + 1, label);
        if (expanded) {
          assert(Math.abs(size.topGap) <= 1.5 && Math.abs(size.bottomGap) <= 1.5, label);
          assert(Math.abs(size.frameWidth - width) <= 1.5, label);
        }
        measurements.push({width, height, expanded, frameHeight: size.frameHeight, available: size.available});
      }
    }
  } finally {
    if (await fullscreen.getAttribute('aria-pressed') === 'true') await fullscreen.click();
    await page.setViewportSize(original);
    await page.evaluate(async y => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.scrollTo(0, y);
    }, scroll);
  }
  return measurements;
}

/** Use screen coordinates so Playwright cannot scroll an off-screen button into view. */
export async function checkFloatingControls(page, id, screenshot) {
  const chart = page.locator('#' + id);
  const previous = await page.evaluate(() => scrollY);
  try {
    let pinned = false;
    for (const fraction of [.3, .75]) {
      const box = await chart.evaluate(async (svg, fraction) => {
        const frame = svg.parentElement, nav = document.getElementById('analysisNavigation');
        const rect = svg.getBoundingClientRect();
        window.scrollBy(0, rect.top + rect.height * fraction - nav.getBoundingClientRect().bottom - 14);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const group = frame.querySelector('.chart-fit-controls').getBoundingClientRect();
        const plot = svg.getBoundingClientRect(), navBottom = nav.getBoundingClientRect().bottom;
        const buttons = [...frame.querySelectorAll('.chart-fit-controls > button')].map(button => {
          const rect = button.getBoundingClientRect(), x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
          return { x, y, action: button.dataset.chartAction ?? button.dataset.fitAxis,
            hit: button.contains(document.elementFromPoint(x, y)) };
        });
        return { top: group.top, bottom: group.bottom, right: group.right, plotRight: plot.right, plotBottom: plot.bottom,
          navBottom, pinned: plot.top < navBottom && group.top >= navBottom, buttons };
      }, fraction);
      assert(box.top >= box.navBottom - 1 && box.bottom <= box.plotBottom + 1 &&
        Math.abs(box.right - box.plotRight) <= 1, id + ': controls stay inside their visible chart ' + JSON.stringify(box));
      assert.deepEqual(box.buttons.map(button => button.action), ['zoom', 'x', 'y', 'both', 'fullscreen']);
      assert(box.buttons.every(button => button.hit), id + ': five unobstructed chart buttons ' + JSON.stringify(box));
      const whole = box.buttons.find(button => button.action === 'both');
      await page.mouse.click(whole.x, whole.y);
      if (screenshot && box.pinned && !pinned) await page.screenshot({ path: screenshot });
      pinned ||= box.pinned;
    }
    return pinned;
  } finally { await page.evaluate(y => window.scrollTo(0, y), previous); }
}

export async function checkChartExit(page, firstId, nextId) {
  const next = page.locator('#' + nextId);
  await next.evaluate(svg => {
    const rect = svg.getBoundingClientRect(), bottom = document.getElementById('analysisNavigation').getBoundingClientRect().bottom;
    window.scrollBy(0, rect.top + rect.height / 2 - bottom);
  });
  const location = await page.evaluate(([firstId, nextId]) => {
    const controls = id => document.getElementById(id).parentElement.querySelector('.chart-fit-controls').getBoundingClientRect();
    return { first: controls(firstId).bottom, next: controls(nextId).top,
      navigation: document.getElementById('analysisNavigation').getBoundingClientRect().bottom,
      pageButton: document.getElementById('fitTrajectorySequence').getBoundingClientRect().bottom };
  }, [firstId, nextId]);
  assert(location.first <= location.navigation && location.pageButton <= location.navigation &&
    location.next >= location.navigation, 'only the current figure floats below navigation ' + JSON.stringify(location));
}
