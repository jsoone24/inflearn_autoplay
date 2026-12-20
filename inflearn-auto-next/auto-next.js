(() => {
  'use strict';
  if (window.top !== window.self) return;

  const lecturePath = /^\/courses?\/lecture\/?$/;
  if (!lecturePath.test(location.pathname)) return;

  const version = chrome.runtime.getManifest().version;
  const key = 'inflearn-auto-next-enabled-v2';
  const controlSelector = 'button, a[href], [role="button"], [role="link"], [tabindex][aria-label], [tabindex][aria-labelledby]';
  const outlineSelector = '[data-accordion], [aria-label="커리큘럼"], [aria-label="강의 커리큘럼"], [aria-label="Curriculum" i], [aria-label="Course curriculum" i], [role="tabpanel"][id$="-panel-curriculum"]';
  const quizSelector = '[data-unit-type="quiz" i], [data-type="quiz" i]';
  const rowSelector = 'li, [role="listitem"], [data-unit-id]';
  const lessonNext = /^(?:다음(?:수업|강의|영상|레슨)(?:보기(?:다음수업)?|으로이동|로이동|이동|재생)?|(?:goto|play)?next(?:lesson|lecture|video|unit))$/;
  const lessonPrevious = /^(?:이전(?:수업|강의|영상)(?:으로이동|로이동|보기)?|(?:goto)?previous(?:lesson|lecture|video|unit))$/;
  const consumedVideos = new WeakMap();
  let enabled = false;
  try { enabled = localStorage.getItem(key) === 'true'; } catch {}
  let visit;
  let waitUntil = 0;
  let checkQueued = false;
  let waiting = false;

  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.style.cssText = 'position:fixed;left:16px;top:60px;z-index:2147483647;padding:8px 12px;border:1px solid #ffffff55;border-radius:18px;background:#153e30;color:white;font:13px sans-serif;cursor:pointer;opacity:.9;';
  function renderToggle() {
    let state = 'OFF';
    if (enabled) state = waiting ? 'ON · 다음 수업 대기' : 'ON';
    toggle.textContent = '자동 넘김 ' + state + ' · v' + version;
    toggle.title = waiting ? '이동할 다음 수업을 확인할 수 없어 대기 중입니다.' : '영상이 끝나면 다음 수업으로 이동합니다. 퀴즈를 인식하면 멈춥니다.';
    toggle.setAttribute('aria-pressed', String(enabled));
  }
  function showWaiting(value) {
    if (waiting === value) return;
    waiting = value;
    renderToggle();
  }
  toggle.addEventListener('click', () => {
    enabled = !enabled;
    visit = null;
    waiting = false;
    try { localStorage.setItem(key, String(enabled)); } catch {}
    renderToggle();
    queueCheck();
  });
  renderToggle();
  document.documentElement.append(toggle);

  function visible(element) {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  }

  function usable(element) {
    return visible(element) && getComputedStyle(element).pointerEvents !== 'none' && !element.closest(
      ':disabled, [inert], [aria-hidden="true"], [aria-disabled="true"], [data-disabled]:not([data-disabled="false"]), [data-locked="true"]'
    );
  }

  function label(control) {
    const ids = (control.getAttribute('aria-labelledby') || '').trim().split(/\s+/).filter(Boolean);
    const referenced = ids.map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
    const name = referenced || control.getAttribute('aria-label') || control.getAttribute('title') || control.innerText?.trim()
      || control.querySelector('img[alt]')?.alt || control.querySelector('svg[aria-label]')?.getAttribute('aria-label')
      || control.querySelector('svg title')?.textContent || '';
    return name.normalize('NFKC').toLowerCase().replace(/[\s\u200B-\u200D\uFEFF]+/g, '');
  }

  function linkedUnit(link, unit) {
    if (!link || !link.matches('a[href]') || link.hasAttribute('download')
        || (link.target && link.target !== '_self')) return null;
    let url;
    try { url = new URL(link.href); } catch { return null; }
    if (url.origin !== location.origin || !lecturePath.test(url.pathname)
        || url.searchParams.get('courseId') !== unit.courseId) return null;
    return url.searchParams.get('unitId');
  }

  function stepIcon(control, direction) {
    return !!control.querySelector('[data-icon="' + direction + '-step"], [data-icon="step-' + direction + '"]');
  }

  function previousInGroup(control) {
    // An unlabelled arrow in a player toolbar or an arbitrary pager is ambiguous.
    let group = control.parentElement;
    for (let depth = 0; group && depth < 3 && !group.matches('main,body,html'); depth++, group = group.parentElement) {
      const peers = [...group.querySelectorAll(controlSelector)].filter(visible);
      if (peers.length > 4) return false;
      if (peers.some(peer => peer !== control && (lessonPrevious.test(label(peer))
          || ['이전', 'previous'].includes(label(peer)) || stepIcon(peer, 'backward')))) return true;
    }
    return false;
  }

  function quizTarget(el) {
    if (el.closest(quizSelector)) return true;
    const link = el.closest('a[href]');
    if (link && new URLSearchParams(link.search).get('type')?.toUpperCase() === 'QUIZ') return true;
    return /퀴즈|quiz/.test(label(el));
  }

  function quizPrompt(el) {
    if (el.closest(outlineSelector + ', ' + rowSelector)) return false;
    const name = label(el);
    if (/^(?:퀴즈|gotoquiz|takequiz|generatequiz|createquiz)/.test(name)) return true;
    return (lessonNext.test(name.split(':', 1)[0]) || el.matches('a[rel~="next"]')) && quizTarget(el);
  }

  function nextRank(control, unit, player) {
    if (control === toggle || control.closest('form, aside, [role="menu"], [data-unit-id], [aria-roledescription="carousel" i]')) return 0;
    const nav = control.closest('nav, [role="navigation"]');
    if (nav && /페이지|문제|pagination|carousel|question/i.test(nav.getAttribute('aria-label') || '')) return 0;
    const dest = linkedUnit(control, unit);
    if (control.matches('a[href]') && (!dest || dest === unit.id)) return 0;
    if (dest && control.relList.contains('next')) return 4;
    const name = label(control);
    if (lessonNext.test(name.split(':', 1)[0])) return player?.contains(control) ? 5 : 3;
    const shortNext = name === '다음' || name === 'next';
    if (!shortNext && (name || !stepIcon(control, 'forward'))) return 0;
    if (control.closest('[aria-label="영상 하단 버튼"], [aria-label="수업 탐색"], [aria-label="Lesson navigation" i]')) return 2;
    if (shortNext && stepIcon(control, 'forward')) return 2;
    return previousInGroup(control) ? 1 : 0;
  }

  function outlineRowId(row, unit) {
    if (row.dataset.unitId) return row.dataset.unitId;
    const link = row.matches('a[href]') ? row : row.querySelector('a[href]');
    return linkedUnit(link, unit);
  }

  function currentRow(root, unit) {
    const marked = root.querySelectorAll('[data-unit-id="' + CSS.escape(unit.id) + '"]');
    if (marked.length) return marked.length === 1 ? marked[0] : null;
    const rows = new Set();
    for (const link of root.querySelectorAll('a[href]')) {
      if (linkedUnit(link, unit) === unit.id) rows.add(link.closest(rowSelector) || link);
    }
    if (rows.size) return rows.size === 1 ? [...rows][0] : null;
    const active = [...root.querySelectorAll('[aria-current="page"], [aria-current="step"]')].filter(visible);
    if (active.length !== 1) return null;
    const row = active[0].closest(rowSelector) || active[0];
    if (!root.contains(row) || outlineRowId(row, unit)) return null;
    // A stale aria-current after a route change must not advance a different lesson.
    const title = (row.querySelector('.unit-title') || active[0]).textContent.trim().replace(/^\d+\.\s*/, '');
    const headings = document.querySelectorAll('h1, [role="heading"][aria-level="1"]');
    return title && [...headings].some(el => el.textContent.trim() === title) ? row : null;
  }

  function sectionOf(accordion, row) {
    let child = row;
    while (child.parentElement && child.parentElement !== accordion) child = child.parentElement;
    return child;
  }

  function curriculumStep(unit, controls, scope) {
    const roots = [...scope.querySelectorAll(outlineSelector)].filter(el => !el.matches(controlSelector) && usable(el));
    if (scope instanceof Element && scope.matches(outlineSelector)) roots.unshift(scope);
    for (const item of scope.querySelectorAll('[data-unit-id="' + CSS.escape(unit.id) + '"]')) {
      const list = item.closest('ol, ul, [role="list"]');
      if (list && usable(list) && (list.matches('ol') || item.querySelector('.unit-title'))
          && !roots.some(root => root.contains(item))) roots.push(list);
    }
    for (const root of roots) {
      // Match the current ID, then move one row in the published order. IDs are not sequential.
      const row = currentRow(root, unit);
      if (!row) continue;
      let next = row.nextElementSibling;
      const accordion = row.closest('[data-accordion]');
      let section = accordion && sectionOf(accordion, row);
      if (!next && section) {
        section = section.nextElementSibling;
        if (!section) return { blocked: true };
        next = section.querySelector(rowSelector);
      }
      if (section) {
        const header = section.querySelector('button[data-accordion-control], button[aria-expanded][aria-controls]');
        if (header?.getAttribute('aria-expanded') === 'false' && usable(header)) return { element: header, prepare: 'section' };
      }
      if (!next || quizTarget(next) || next.querySelector(quizSelector)
          || !next.matches(rowSelector + ', a[href]') || !usable(next)
          || next.querySelector('[data-icon="lock"], [data-icon="lock-keyhole"], [data-locked="true"]')) return { blocked: true };
      const id = outlineRowId(next, unit);
      if (!id || id === unit.id) return { blocked: true };
      const link = next.matches('a[href]') ? next : [...next.querySelectorAll('a[href]')].find(el => linkedUnit(el, unit) === id);
      // The nested status button marks a unit complete. Use only the navigation surface.
      const rowAction = next.matches('[role="link"], [data-dd-action-name$="유닛변경"]') ? next : null;
      const target = link || rowAction || next.querySelector('[data-dd-action-name$="유닛변경"]') || next.querySelector('.unit-title');
      if (target && usable(target) && !target.closest('[data-dd-action-name="유닛 완료 버튼"]')
          && (!target.closest('a[href]') || linkedUnit(target.closest('a[href]'), unit) === id)) {
        return { element: target, destination: id };
      }
      return { blocked: true };
    }

    const tab = new URLSearchParams(location.search).get('tab');
    if (scope !== document || tab === 'curriculum') return null;
    const opener = controls.find(el => !el.matches('a[href]') && ['커리큘럼', 'curriculum'].includes(label(el))
      && el.getAttribute('aria-selected') !== 'true' && el.getAttribute('aria-expanded') !== 'true' && usable(el));
    return opener ? { element: opener, prepare: 'outline' } : null;
  }

  function currentUnit() {
    if (!lecturePath.test(location.pathname)) return null;
    const params = new URLSearchParams(location.search);
    const type = params.get('type') || 'LECTURE';
    const courseId = params.get('courseId');
    const unitId = params.get('unitId');
    if (!courseId || !unitId || type !== 'LECTURE') return null;
    return { type, courseId, id: unitId, key: [courseId, type, unitId].join(':') };
  }

  function syncVisit() {
    const unit = currentUnit();
    if (unit?.key !== visit?.key) {
      visit = unit && { ...unit, endedAt: null, video: null, prepared: new Map(), clicks: 0 };
      showWaiting(false);
    }
    return visit;
  }

  function endedVideo(player, unit) {
    const videos = [...(player || document).querySelectorAll('video')].filter(video =>
      video === document.pictureInPictureElement || visible(video));
    const video = videos.length ? videos[0] : unit.video;
    if (!video || videos.length > 1 || !video.ended || video.seeking) return null;
    const departed = consumedVideos.get(video);
    return departed && departed !== unit.key ? null : video;
  }

  function act(step, unit, now) {
    if (!step?.element || !usable(step.element)) return;
    if (!step.prepare && quizTarget(step.element)) {
      showWaiting(true);
      return;
    }
    if (step.prepare) {
      const previous = unit.prepared.get(step.prepare);
      if (previous && (previous.count >= 2 || now - previous.time < 1800
          || (previous.element === step.element && previous.width === window.innerWidth))) return;
      unit.prepared.set(step.prepare, { element: step.element, width: window.innerWidth, time: now, count: (previous?.count || 0) + 1 });
    } else {
      if (unit.destination && step.destination && unit.destination !== step.destination) return;
      unit.lastElement = step.element;
      unit.destination = step.destination || unit.destination;
      unit.retryAfter = now + 5000;
      unit.clicks++;
      if (unit.video) consumedVideos.set(unit.video, unit.key);
      waitUntil = now + 1500;
    }
    showWaiting(false);
    step.element.click();
  }

  function hasDraft() {
    const fields = document.querySelectorAll('textarea, [contenteditable="true"]');
    return [...fields].some(el =>
      usable(el) && (el === document.activeElement || (el.value ?? el.textContent).trim()));
  }

  function check() {
    if (!enabled || document.hidden) return;
    const unit = syncVisit();
    const now = Date.now();
    if (!unit || now < waitUntil || unit.clicks >= 2 || now < (unit.retryAfter || 0)) return;
    if (unit.lastElement?.isConnected && usable(unit.lastElement)) return;
    const player = document.querySelector('#player-container, [aria-label="player-container"]');
    unit.video = endedVideo(player, unit);
    if (!unit.video) {
      unit.endedAt = null;
      showWaiting(false);
      return;
    }

    // Switching lessons or opening the curriculum can discard an unsent note.
    if (hasDraft()) return;
    const modal = [...document.querySelectorAll('[aria-modal="true"], dialog[open]')].filter(visible).at(-1);
    const controls = [...(modal || document).querySelectorAll(controlSelector)].filter(el =>
      visible(el) && !el.closest('[inert], [aria-hidden="true"]'));
    // A quiz prompt must take precedence over generic next buttons and outline fallbacks.
    if (controls.some(quizPrompt)) {
      showWaiting(true);
      return;
    }
    unit.endedAt ??= now;
    let rank = 0;
    let best = [];
    for (const el of controls) {
      const score = nextRank(el, unit, player);
      if (!score || score < rank || (modal && score < 3)) continue;
      if (score > rank) best = [];
      rank = score;
      best.push(el);
    }
    if (rank < 5 && now - unit.endedAt < 1500) return;
    const enabledNext = best.filter(usable);
    if (rank && !enabledNext.length) {
      showWaiting(now - unit.endedAt >= 4000);
      return;
    }
    const next = enabledNext.length === 1 ? enabledNext[0] : null;
    if (rank > 1 && next) {
      act({ element: next, destination: linkedUnit(next, unit) }, unit, now);
      return;
    }
    if (now - unit.endedAt < 1500 || (modal && !unit.prepared.has('outline'))) return;
    // Two generic arrows can also be a pager. Prefer the curriculum when it exists.
    const step = curriculumStep(unit, controls, modal || document);
    if (step?.element) {
      act(step, unit, now);
    } else if (!step && rank === 1 && next) {
      act({ element: next, destination: linkedUnit(next, unit) }, unit, now);
    } else {
      showWaiting(now - unit.endedAt >= 4000);
    }
  }

  function queueCheck() {
    if (!enabled || document.hidden || checkQueued) return;
    checkQueued = true;
    window.setTimeout(() => {
      checkQueued = false;
      check();
    }, 100);
  }

  new MutationObserver(queueCheck).observe(document.body, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['class', 'style', 'hidden', 'inert', 'disabled', 'aria-hidden', 'aria-disabled', 'aria-label',
      'aria-labelledby', 'aria-expanded', 'data-unit-id', 'data-locked', 'href', 'rel', 'title'],
  });
  document.addEventListener('ended', event => {
    const unit = syncVisit();
    const video = event.target;
    if (enabled && unit?.type === 'LECTURE' && video instanceof HTMLVideoElement && video.ended
        && (video.closest('#player-container, [aria-label="player-container"]') || document.querySelectorAll('video').length === 1)) {
      unit.video = video;
    }
    queueCheck();
  }, true);
  document.addEventListener('playing', event => {
    consumedVideos.delete(event.target);
    queueCheck();
  }, true);
  for (const event of ['fullscreenchange', 'visibilitychange']) {
    document.addEventListener(event, queueCheck, true);
  }
  window.addEventListener('resize', queueCheck);
  window.addEventListener('popstate', queueCheck);
  window.setInterval(queueCheck, 1000);
  queueCheck();
})();
