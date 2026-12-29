  // Second title
  const title2Page = await context.newPage();
  title2Page.on('console', msg => {
    const text = msg.text();
    if (msg.type() === 'error') errors.push(text);
    else if (msg.type() === 'warning') errors.push('[warn] ' + text);
    else infos.push(text.slice(0, 200));
  });
  title2Page.on('pageerror', e => pageErrors.push(e.message));
  await title2Page.goto(BASE, { waitUntil: 'load', timeout: 60000 });
  await title2Page.waitForFunction(() => document.querySelector('#searchInput'), { timeout: 30000 });
  await title2Page.fill('#searchInput', 'Naruto');
  await title2Page.keyboard.press('Enter');
  await title2Page.waitForTimeout(15000);
  const secondCards = await title2Page.$$eval('.manga-card', cards => cards.length);
  await record('second-title-search', { title: 'Naruto', cards: secondCards });
  if (!secondCards) throw new Error('No manga cards after Naruto search');

  await title2Page.click('.manga-card');
  await title2Page.waitForFunction(() => document.querySelector('#detailOverlay') || document.querySelector('#readerPages'), { timeout: 45000 });
  await record('opened-second-title', { detailVisible: !!(await title2Page.$('#detailOverlay')), readerVisible: !!(await title2Page.$('#readerPages')) });

  if (await title2Page.$('#readerPages') && !(await title2Page.$eval('#readerPages', el => el.classList.contains('hidden') ? true : false)) && (await title2Page.$eval('#readerPages img[data-page]', imgs => imgs && imgs.length ? imgs.length : 0)) > 0) {
    await record('opened-second-chapter-directly', { ok: true });
  } else if (await title2Page.$('#detailOverlay')) {
    await openChapterFromListOrRows(title2Page);
    await record('opened-second-chapter-from-list', { ok: true });
  } else {
    throw new Error('opened second title but neither detail overlay nor reader appeared');
  }

  const secondPages = await title2Page.$eval('#readerPages', el => el.querySelectorAll('img[data-page]').length);
  await record('second-chapter-page-count', { pages: secondPages });
  if (!secondPages || secondPages < 1) throw new Error('Second chapter opened but no page images rendered');
  const secondReaderBodyVisible = await title2Page.$eval('#readerPages', el => el.classList.contains('hidden') ? false : true);
  if (!secondReaderBodyVisible) throw new Error('Second reader pages container is hidden');

  const secondMiddle = await scrollToMiddle(title2Page, secondPages);
  const secondPageAfterScroll = await readerPageFromUI(title2Page);
  await record('second-scrolled-to-middle', { middleIndex: secondMiddle, pageAfterScroll: secondPageAfterScroll });

  await title2Page.reload({ waitUntil: 'load', timeout: 120000 });
  await title2Page.waitForFunction(() => { try { const el = document.querySelector('#readerPages'); return el && el.querySelectorAll && el.querySelectorAll('img[data-page]').length > 0 && !el.classList.contains('hidden'); } catch { return false; } }, { timeout: 120000 });
  const secondPageAfterRefresh = await readerPageFromUI(title2Page);
  await record('second-refresh', { pageAfterRefresh: secondPageAfterRefresh, restored: secondPageAfterRefresh === secondPageAfterScroll });
  await record('resume-after-second-refresh', await resumeStoreInfo());
