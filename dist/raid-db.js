'use strict';

(() => {
  const MAX_SELECTED = 4;

  const state = {
    data: null,
    selectedIds: [],
    activeHeroId: null,
    chainView: 'raid', // Default to "With Chain Delay (+0.35s)" ('raid' | 'both' | 'code')
    rosterOpen: true,
    collapsed: {
      chain: false,
      ws: false,
      ls: false,
      normal: false
    },
    mythToggle: {},    // heroId -> boolean (true = Myth, false = 5★)
    loadoutByHero: {}, // heroId -> loadout.id
    distanceByHero: {} // heroId -> number (tiles)
  };

  const els = {
    teamCount: document.getElementById('team-count'),
    teamHint: document.getElementById('team-hint'),
    teamSlots: document.getElementById('team-slots'),
    toggleRosterBtn: document.getElementById('toggle-roster-btn'),
    clearTeamBtn: document.getElementById('clear-team-btn'),
    selectorSection: document.getElementById('selector-section'),
    rosterCount: document.getElementById('roster-count'),
    heroSearch: document.getElementById('hero-search'),
    elementFilter: document.getElementById('element-filter'),
    tierFilter: document.getElementById('tier-filter'),
    triggerFilter: document.getElementById('trigger-filter'),
    heroGrid: document.getElementById('hero-grid'),
    selectorStatus: document.getElementById('selector-status'),
    timingWorkspace: document.getElementById('timing-workspace'),
    emptyWorkspace: document.getElementById('empty-workspace'),
    teamChainOverview: document.getElementById('team-chain-overview'),
    heroTabs: document.getElementById('hero-tabs'),
    heroPanel: document.getElementById('hero-panel')
  };

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtSec(val) {
    return `${val.toFixed(2)}s`;
  }

  function fmtDelta(val) {
    return `+${val.toFixed(2)}s`;
  }

  function fmtPct(val) {
    if (val == null || val === 0) return '—';
    const rounded = Math.round(val * 100) / 100;
    return `${rounded}%`;
  }

  function getHero(id) {
    return state.data.heroes.find(h => h.id === id) || null;
  }

  function getLoadout(hero) {
    const wanted = state.loadoutByHero[hero.id];
    return hero.loadouts.find(l => l.id === wanted) || hero.loadouts[0];
  }

  function isMythMode(hero) {
    if (!hero.hasMyth) return false;
    if (state.mythToggle[hero.id] === undefined) return true;
    return state.mythToggle[hero.id];
  }

  function getHeroSprite(hero) {
    return isMythMode(hero) ? hero.sprites.pixel : (hero.sprites.pixelBase || hero.sprites.pixel);
  }

  function getActiveDistanceModel(loadout) {
    return (loadout.chainSkill && loadout.chainSkill.distanceModel) ||
      (loadout.weaponSkill && loadout.weaponSkill.distanceModel) ||
      (loadout.leaderSkill && loadout.leaderSkill.distanceModel) ||
      (loadout.normalAttack && loadout.normalAttack.distanceModel) ||
      null;
  }

  function getDistance(hero, loadout) {
    if (state.distanceByHero[hero.id] !== undefined) {
      return state.distanceByHero[hero.id];
    }
    const model = getActiveDistanceModel(loadout);
    return model ? model.defaultDistance : 3.0;
  }

  function computeTravelOffset(model, dist, tick) {
    if (!model) return 0;
    if (model.type === 'projectile') {
      return Math.max(0, dist - (model.spawnOffset || 0)) / model.speed;
    }
    if (model.type === 'expanding_first_tick') {
      return tick && tick.scalesWithDistance ? Math.min(dist, model.maxRange || 7) / model.speed : 0;
    }
    return 0;
  }

  function resolveTicks(skill, dist) {
    const model = skill.distanceModel || null;
    return skill.ticks.map(t => {
      const travel = computeTravelOffset(model, dist, t);
      return {
        ...t,
        travel,
        resolvedTime: t.time + travel
      };
    });
  }

  function getChainAilmentTick(chainSkill, dist) {
    const ticks = resolveTicks(chainSkill, dist);
    return ticks.find(t => t.ailment) || ticks[ticks.length - 1];
  }

  function describeRangeLabel(dist) {
    if (dist <= 0.5) return 'Point-blank (touching boss)';
    if (dist <= 2.0) return 'Melee range (~1–2 tiles)';
    if (dist <= 4.0) return 'Mid range (~3–4 tiles)';
    if (dist <= 5.5) return 'Ranged (~5 tiles)';
    return 'Far / screen edge (~6–7 tiles)';
  }

  function setStatus(msg) {
    els.selectorStatus.textContent = msg;
  }

  function syncUrl() {
    const url = new URL(location.href);
    if (state.selectedIds.length) {
      url.searchParams.set('heroes', state.selectedIds.join(','));
    } else {
      url.searchParams.delete('heroes');
    }
    history.replaceState(null, '', url);
  }

  function toggleHero(heroId) {
    const idx = state.selectedIds.indexOf(heroId);
    if (idx !== -1) {
      state.selectedIds.splice(idx, 1);
      if (state.activeHeroId === heroId) {
        state.activeHeroId = state.selectedIds[Math.max(0, idx - 1)] ?? state.selectedIds[0] ?? null;
      }
      setStatus('');
    } else {
      if (state.selectedIds.length >= MAX_SELECTED) {
        setStatus(`Team limit reached (${MAX_SELECTED} heroes max). Remove one hero to add another.`);
        return;
      }
      state.selectedIds.push(heroId);
      state.activeHeroId = heroId;
      setStatus('');
    }
    syncUrl();
    renderAll();
  }

  function selectActiveHero(heroId) {
    if (!state.selectedIds.includes(heroId)) return;
    state.activeHeroId = heroId;
    renderAll();
  }

  function renderTeamBar() {
    const count = state.selectedIds.length;
    els.teamCount.textContent = `${count} / ${MAX_SELECTED}`;
    els.clearTeamBtn.disabled = count === 0;
    els.toggleRosterBtn.textContent = state.rosterOpen ? 'Hide hero roster' : 'Show hero roster';
    els.toggleRosterBtn.setAttribute('aria-expanded', String(state.rosterOpen));
    els.selectorSection.classList.toggle('collapsed', !state.rosterOpen);

    els.teamHint.textContent = count === 0
      ? 'Pick up to 4 heroes below to open their timing tabs.'
      : count === MAX_SELECTED
        ? 'Team full (4 / 4). Click any slot to switch tabs, or × to swap a hero.'
        : `Click a slot to jump to that hero’s tab, or pick ${MAX_SELECTED - count} more.`;

    let html = '';
    for (let i = 0; i < MAX_SELECTED; i++) {
      const heroId = state.selectedIds[i];
      const hero = heroId ? getHero(heroId) : null;
      if (hero) {
        const loadout = getLoadout(hero);
        const activeClass = hero.id === state.activeHeroId ? ' active-slot' : '';
        html += `
          <div class="team-slot filled${activeClass}" data-slot-hero="${hero.id}" role="button" tabindex="0" aria-label="View ${esc(hero.name)} timings">
            <span class="team-slot-num">#${i + 1}</span>
            <img class="team-slot-sprite" src="${esc(getHeroSprite(hero))}" alt="${esc(hero.name)} pixel sprite">
            <div class="team-slot-info">
              <strong>${esc(hero.name)}</strong>
              <small>${esc(hero.element)} · ${esc(loadout.chainSkill.trigger)} → ${esc(loadout.chainSkill.connect)}</small>
            </div>
            <button type="button" class="team-slot-remove" data-remove-hero="${hero.id}" aria-label="Remove ${esc(hero.name)}">×</button>
          </div>`;
      } else {
        html += `
          <div class="team-slot">
            <span class="team-slot-num">#${i + 1}</span>
            <span class="team-slot-empty">Empty raid slot</span>
          </div>`;
      }
    }
    els.teamSlots.innerHTML = html;

    els.teamSlots.querySelectorAll('[data-remove-hero]').forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        toggleHero(Number(btn.dataset.removeHero));
      });
    });

    els.teamSlots.querySelectorAll('[data-slot-hero]').forEach(slot => {
      slot.addEventListener('click', () => selectActiveHero(Number(slot.dataset.slotHero)));
      slot.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectActiveHero(Number(slot.dataset.slotHero));
        }
      });
    });
  }

  function renderHeroGrid() {
    const q = els.heroSearch.value.trim().toLowerCase();
    const elFilter = els.elementFilter.value;
    const tierFilter = els.tierFilter.value;
    const triggerFilter = els.triggerFilter.value;
    const delayInGame = state.data.chainDelay.inGameSeconds;

    const filtered = state.data.heroes.filter(hero => {
      if (elFilter !== 'all' && hero.element !== elFilter) return false;
      if (tierFilter === 'myth' && !hero.hasMyth) return false;
      if (tierFilter === 'unique' && hero.rarity !== 'Unique') return false;
      if (tierFilter === 'rare' && hero.rarity !== 'Rare') return false;
      if (triggerFilter !== 'all') {
        const matchesTrig = hero.loadouts.some(l => l.chainSkill && l.chainSkill.trigger === triggerFilter);
        if (!matchesTrig) return false;
      }
      if (!q) return true;
      const chains = hero.loadouts.map(l => `${l.weaponName} ${l.chainSkill?.trigger} ${l.chainSkill?.connect}`).join(' ');
      const hay = `${hero.name} ${hero.title} ${hero.element} ${hero.key} ${hero.role} ${chains}`.toLowerCase();
      return hay.includes(q);
    });

    els.rosterCount.textContent = filtered.length === state.data.heroes.length
      ? `${state.data.heroes.length} heroes`
      : `${filtered.length} / ${state.data.heroes.length} heroes`;

    if (!filtered.length) {
      els.heroGrid.innerHTML = '<p class="subnote">No heroes match your filter.</p>';
      return;
    }

    els.heroGrid.innerHTML = filtered.map(hero => {
      const slotIdx = state.selectedIds.indexOf(hero.id);
      const selected = slotIdx !== -1;
      const loadout = getLoadout(hero);
      const dist = getDistance(hero, loadout);
      const ailmentTick = getChainAilmentTick(loadout.chainSkill, dist);
      const chainRaidTime = ailmentTick.resolvedTime + delayInGame;

      return `
        <button type="button" class="hero-card${selected ? ' selected' : ''}" data-pick-hero="${hero.id}" aria-pressed="${selected}" role="listitem">
          ${selected ? `<span class="slot-badge">#${slotIdx + 1}</span>` : ''}
          <div class="hero-card-top">
            <div class="sprite-stage">
              <img src="${esc(getHeroSprite(hero))}" alt="${esc(hero.name)} in-game sprite" loading="lazy">
            </div>
            <div class="hero-card-meta">
              <span class="hero-card-name" title="${esc(hero.name)}">${esc(hero.name)}</span>
              <div class="hero-card-sub">
                <span class="el-badge el-${esc(hero.element)}">${esc(hero.element)}</span>
                ${hero.hasMyth ? '<span class="tag-pill tag-myth">Myth</span>' : ''}
                ${hero.rarity === 'Rare' ? '<span class="tag-pill tag-rare">2★</span>' : ''}
                ${hero.loadouts.length > 1 ? `<span class="tag-pill tag-type">${hero.loadouts.length} EX</span>` : ''}
              </div>
            </div>
          </div>
          <div class="hero-card-foot">
            <span>${esc(loadout.chainSkill.trigger)} → ${esc(loadout.chainSkill.connect)}</span>
            <span>Chain: <strong>${fmtSec(chainRaidTime)}</strong></span>
          </div>
        </button>`;
    }).join('');

    els.heroGrid.querySelectorAll('[data-pick-hero]').forEach(btn => {
      btn.addEventListener('click', () => toggleHero(Number(btn.dataset.pickHero)));
    });
  }

  function renderTeamChainOverview() {
    if (state.selectedIds.length < 2) {
      els.teamChainOverview.hidden = true;
      els.teamChainOverview.innerHTML = '';
      return;
    }
    const delayInGame = state.data.chainDelay.inGameSeconds;
    els.teamChainOverview.hidden = false;
    els.teamChainOverview.innerHTML = `
      <div class="chain-overview-title">Quick Chain Timing Comparison (Selected Team)</div>
      <div class="chain-overview-grid">
        ${state.selectedIds.map(id => {
          const hero = getHero(id);
          const loadout = getLoadout(hero);
          const dist = getDistance(hero, loadout);
          const ailmentTick = getChainAilmentTick(loadout.chainSkill, dist);
          const codeT = ailmentTick.resolvedTime;
          const raidT = codeT + delayInGame;
          const active = id === state.activeHeroId ? ' active' : '';
          const lsTime = loadout.leaderSkill.available ? fmtSec(loadout.leaderSkill.ticks[0].time) : 'None';
          return `
            <button type="button" class="chain-mini${active}" data-overview-hero="${hero.id}">
              <img src="${esc(getHeroSprite(hero))}" alt="">
              <div class="chain-mini-info">
                <strong>${esc(hero.name)} <span class="tag-pill tag-chain">${esc(loadout.chainSkill.trigger)} → ${esc(loadout.chainSkill.connect)}</span></strong>
                <div class="chain-mini-nums">
                  Raid Chain: <span class="hi">${fmtSec(raidT)}</span> · Code: ${fmtSec(codeT)} · LS: ${lsTime}
                </div>
              </div>
            </button>`;
        }).join('')}
      </div>`;

    els.teamChainOverview.querySelectorAll('[data-overview-hero]').forEach(btn => {
      btn.addEventListener('click', () => selectActiveHero(Number(btn.dataset.overviewHero)));
    });
  }

  function renderTileVisualizer(hero, loadout, dist) {
    const model = getActiveDistanceModel(loadout);
    if (!model) return '';
    const maxTiles = Math.ceil(model.maxDistance || 7);
    const clampedDist = Math.min(maxTiles, Math.max(0, dist));
    const bossPct = Math.min(96, Math.max(6, (clampedDist / maxTiles) * 100));
    const beamLeft = 28; // px from hero center
    const sampleTravel = computeTravelOffset(model, clampedDist, { scalesWithDistance: true });

    const cells = [];
    for (let i = 1; i <= maxTiles; i++) {
      const inSpan = i <= Math.ceil(clampedDist) && clampedDist > 0;
      cells.push(`
        <div class="tile-cell${inSpan ? ' in-span' : ''}" data-snap-tile="${i}" title="Click to set distance to ${i}.0 tiles">
          <span class="tile-cell-num">${i}t</span>
        </div>`);
    }

    const presets = [
      { label: '0t (Point-blank)', val: 0 },
      { label: '1.5t (Melee)', val: 1.5 },
      { label: '3.0t (Mid)', val: 3.0 },
      { label: '5.0t (Far)', val: 5.0 },
      { label: `${maxTiles}.0t (Edge)`, val: maxTiles }
    ].filter(p => p.val <= (model.maxDistance || maxTiles));

    return `
      <div class="tile-visualizer">
        <div class="tile-vis-head">
          <div class="tile-slider-wrap">
            <label class="control-label" for="distance-slider">Boss Distance</label>
            <input id="distance-slider" type="range" min="0" max="${model.maxDistance || 7}" step="0.5" value="${dist}">
            <span id="distance-readout" class="distance-val">${dist.toFixed(1)} tiles</span>
            <span id="distance-travel-pill" class="tile-range-badge">${describeRangeLabel(dist)} · +${sampleTravel.toFixed(2)}s travel</span>
          </div>
          <div class="tile-presets">
            ${presets.map(p => `<button type="button" class="tile-preset-btn${Math.abs(dist - p.val) < 0.01 ? ' active' : ''}" data-preset-dist="${p.val}">${p.label}</button>`).join('')}
          </div>
        </div>
        <div id="tile-grid-arena" class="tile-grid-arena" style="grid-template-columns:repeat(${maxTiles},minmax(0,1fr))" aria-label="Visual tile distance ruler">
          ${cells.join('')}
          <div class="tile-entity-hero">
            <img src="${esc(getHeroSprite(hero))}" alt="${esc(hero.name)}">
          </div>
          <div id="tile-beam" class="tile-beam" style="left:${beamLeft}px;width:calc(${bossPct}% - ${beamLeft}px)"></div>
          <div id="tile-boss" class="tile-entity-boss" style="left:${bossPct}%">
            <span>BOSS</span>
          </div>
        </div>
        <div class="tile-vis-foot">
          <span><strong>Scale guide:</strong> 1 grid square = <strong>1 in-game floor tile</strong> (≈ 1 hero sprite width). Click any tile square or drag the slider to test boss distance.</span>
        </div>
      </div>`;
  }

  function renderTimelineTrack({ label, rightLabel, ticks, maxTime, delayOffset = 0, controlDuration = null, showDelayBand = false }) {
    const safeMax = Math.max(maxTime, 0.5);
    const pct = t => Math.min(100, Math.max(0, (t / safeMax) * 100));

    const delayBand = showDelayBand && delayOffset > 0
      ? `<div class="tl-delay-band" style="width:${pct(delayOffset)}%" title="Chain declare delay: +${delayOffset.toFixed(2)}s"></div>`
      : '';

    const lockBar = controlDuration != null
      ? `<div class="tl-lock-bar" style="left:${pct(delayOffset)}%;width:${pct(controlDuration)}%" title="Control lock: ${fmtSec(controlDuration)}"></div>`
      : '';

    const ticksHtml = ticks.map((t, i) => {
      const timeVal = t.resolvedTime + delayOffset;
      const isAilment = Boolean(t.ailment);
      const stagger = ticks.length > 5 && i % 2 === 1 ? ' style="top:auto;bottom:-18px"' : '';
      return `
        <div class="tl-tick${isAilment ? ' ailment' : ''}" style="left:${pct(timeVal)}%" title="Tick ${t.hit}: ${fmtSec(timeVal)}">
          <span class="tl-tick-label"${stagger}>${timeVal.toFixed(2)}s</span>
        </div>`;
    }).join('');

    return `
      <div class="tl-row">
        <div class="tl-row-label">
          <span>${esc(label)}</span>
          <span>${esc(rightLabel)}</span>
        </div>
        <div class="tl-track">
          ${delayBand}
          ${lockBar}
          ${ticksHtml}
        </div>
        <div class="tl-axis">
          <span>0.00s</span>
          <span>${(safeMax * 0.25).toFixed(2)}s</span>
          <span>${(safeMax * 0.5).toFixed(2)}s</span>
          <span>${(safeMax * 0.75).toFixed(2)}s</span>
          <span>${safeMax.toFixed(2)}s</span>
        </div>
      </div>`;
  }

  function renderChainCard(hero, loadout, dist, myth) {
    const chain = loadout.chainSkill;
    const delayIn = state.data.chainDelay.inGameSeconds;
    const delayReal = state.data.chainDelay.realSeconds;
    const ticks = resolveTicks(chain, dist);
    const firstTick = ticks[0];
    const ailmentTick = ticks.find(t => t.ailment) || ticks[ticks.length - 1];
    const totalDps = myth && chain.dpsMyth != null ? chain.dpsMyth : chain.dpsBase;
    const maxScale = Math.max(ailmentTick.resolvedTime + delayIn, chain.totalDuration + delayIn, 1.2) * 1.08;

    const showCode = state.chainView === 'both' || state.chainView === 'code';
    const showRaid = state.chainView === 'both' || state.chainView === 'raid';
    const collapsed = state.collapsed.chain;

    const timelineRows = [];
    if (showRaid) {
      timelineRows.push(renderTimelineTrack({
        label: `In-Game Raid Timing (+${delayIn.toFixed(2)}s Chain Declare Delay)`,
        rightLabel: `Min timer to hit on ailment: ${fmtSec(ailmentTick.resolvedTime + delayIn)} (${fmtSec(ailmentTick.resolvedTime + delayReal)} real)`,
        ticks,
        maxTime: maxScale,
        delayOffset: delayIn,
        controlDuration: chain.controlDuration,
        showDelayBand: true
      }));
    }
    if (showCode) {
      timelineRows.push(renderTimelineTrack({
        label: 'Theoretical (Game Code · from OnStart = 0.00s)',
        rightLabel: `Ailment hit at ${fmtSec(ailmentTick.resolvedTime)} · Control lock ${fmtSec(chain.controlDuration)}`,
        ticks,
        maxTime: maxScale,
        delayOffset: 0,
        controlDuration: chain.controlDuration,
        showDelayBand: false
      }));
    }

    const versionSummary = state.chainView === 'both' ? `
      <div class="chain-compare-grid">
        <div class="chain-version-box raid-ver">
          <div class="chain-version-title">
            <span>In-Game Raid Timing (w/ Chain Delay)</span>
            <span class="tag-pill tag-ailment">+${delayIn.toFixed(2)}s in-game · +${delayReal.toFixed(2)}s real</span>
          </div>
          <p class="chain-version-sub">Includes <code>DeclaringState</code> slow-mo + wind-up. Compare directly against the boss ailment timer.</p>
          <div class="kpi-row" style="margin-bottom:0">
            <div class="kpi highlight"><span class="kpi-label">First Hit</span><span class="kpi-value">${fmtSec(firstTick.resolvedTime + delayIn)}</span><span class="kpi-sub">${fmtSec(firstTick.resolvedTime + delayReal)} real</span></div>
            <div class="kpi highlight"><span class="kpi-label">Min Timer to hit on ailment</span><span class="kpi-value">${fmtSec(ailmentTick.resolvedTime + delayIn)}</span><span class="kpi-sub">${fmtSec(ailmentTick.resolvedTime + delayReal)} real</span></div>
            <div class="kpi"><span class="kpi-label">Control Lock Ends</span><span class="kpi-value">${fmtSec(chain.controlDuration + delayIn)}</span><span class="kpi-sub">${fmtSec(chain.controlDuration + delayReal)} real</span></div>
          </div>
        </div>
        <div class="chain-version-box">
          <div class="chain-version-title">
            <span>Theoretical (Game Code)</span>
            <span class="tag-pill tag-type">Raw Lua / Graph</span>
          </div>
          <p class="chain-version-sub">Measured from <code>OnStart</code> (<code>0.00s</code>), excluding the Chain icon declare animation.</p>
          <div class="kpi-row" style="margin-bottom:0">
            <div class="kpi"><span class="kpi-label">First Hit</span><span class="kpi-value">${fmtSec(firstTick.resolvedTime)}</span></div>
            <div class="kpi"><span class="kpi-label">Ailment Hit (Code)</span><span class="kpi-value">${fmtSec(ailmentTick.resolvedTime)}</span></div>
            <div class="kpi"><span class="kpi-label">Control Lock</span><span class="kpi-value">${fmtSec(chain.controlDuration)}</span></div>
          </div>
        </div>
      </div>` : `
      <div class="kpi-row">
        <div class="kpi${showRaid ? ' highlight' : ''}">
          <span class="kpi-label">First Hit</span>
          <span class="kpi-value">${fmtSec(firstTick.resolvedTime + (showRaid ? delayIn : 0))}</span>
          ${showRaid ? `<span class="kpi-sub">${fmtSec(firstTick.resolvedTime + delayReal)} real</span>` : '<span class="kpi-sub">Raw code</span>'}
        </div>
        <div class="kpi${showRaid ? ' highlight' : ''}">
          <span class="kpi-label">${showRaid ? 'Min Timer to hit on ailment' : 'Ailment Hit (Code)'}</span>
          <span class="kpi-value">${fmtSec(ailmentTick.resolvedTime + (showRaid ? delayIn : 0))}</span>
          ${showRaid ? `<span class="kpi-sub">${fmtSec(ailmentTick.resolvedTime + delayReal)} real</span>` : '<span class="kpi-sub">Raw code</span>'}
        </div>
        <div class="kpi">
          <span class="kpi-label">Control Lock</span>
          <span class="kpi-value">${fmtSec(chain.controlDuration + (showRaid ? delayIn : 0))}</span>
          <span class="kpi-sub">Total ${fmtSec(chain.totalDuration + (showRaid ? delayIn : 0))}</span>
        </div>
        <div class="kpi">
          <span class="kpi-label">Total DPS (${myth && chain.dpsMyth != null ? 'Myth' : '5★'})</span>
          <span class="kpi-value">${fmtPct(totalDps)}</span>
          <span class="kpi-sub">${ticks.length} hit${ticks.length > 1 ? 's' : ''} · ${esc(chain.damageType)}</span>
        </div>
      </div>`;

    const tableRows = ticks.map((t, idx) => {
      const prev = idx > 0 ? ticks[idx - 1].resolvedTime : null;
      const delta = prev == null ? '—' : fmtDelta(t.resolvedTime - prev);
      const dpsVal = myth && t.dpsMyth != null ? t.dpsMyth : t.dpsBase;
      const shareVal = dpsVal && totalDps ? Math.round((dpsVal / totalDps) * 1000) / 10 : (t.sharePct || 0);
      const dmgCell = dpsVal ? `${shareVal}% (${fmtPct(dpsVal)})` : '0% (Utility)';
      const effects = [];
      if (t.buff) effects.push(`<span class="tag-pill tag-buff">${esc(t.buff)}</span>`);
      if (t.ailment && chain.connect !== 'None') effects.push(`<span class="tag-pill tag-ailment">Applies ${esc(chain.connect)}</span>`);
      else if (t.effect) effects.push(esc(t.effect));
      return `
        <tr class="${t.ailment ? 'ailment-row' : ''}">
          <td class="num">#${t.hit}</td>
          ${showRaid ? `<td class="num col-raid">${fmtSec(t.resolvedTime + delayIn)}</td><td class="num col-real">${fmtSec(t.resolvedTime + delayReal)}</td>` : ''}
          ${showCode ? `<td class="num col-code">${fmtSec(t.resolvedTime)}</td>` : ''}
          <td>${delta}</td>
          <td class="num">${dmgCell}</td>
          <td>${effects.length ? effects.join(' ') : '—'}</td>
        </tr>`;
    }).join('');

    return `
      <article class="action-card chain-card${collapsed ? ' is-collapsed' : ''}" data-section-card="chain">
        <div class="action-head-bar" data-toggle-section="chain">
          <div class="action-head-left">
            <div class="action-kicker">Chain Skill · ${esc(chain.trigger)} → ${esc(chain.connect)}</div>
            <h3>
              ${esc(chain.name)}
              <span class="tag-pill tag-chain">${esc(chain.trigger)} → ${esc(chain.connect)}</span>
              <span class="tag-pill tag-type">${esc(chain.damageType)}</span>
              ${totalDps ? `<span class="tag-pill tag-type">${fmtPct(totalDps)} DPS</span>` : ''}
            </h3>
          </div>
          <div class="action-head-right">
            <span class="collapse-summary">Min timer: <strong>${fmtSec(ailmentTick.resolvedTime + delayIn)}</strong> · ${ticks.length} hit${ticks.length > 1 ? 's' : ''}</span>
            <button type="button" class="collapse-btn" data-toggle-section="chain" aria-expanded="${!collapsed}">
              <span class="collapse-chevron">▾</span> ${collapsed ? 'Expand' : 'Collapse'}
            </button>
          </div>
        </div>

        <div class="action-body">
          <div class="action-subbar">
            <span class="action-code">Timing Mode</span>
            <div class="seg-group" role="group" aria-label="Chain timing display mode">
              <button type="button" class="seg-btn${state.chainView === 'raid' ? ' active' : ''}" data-chain-view="raid">With Chain Delay (+0.35s)</button>
              <button type="button" class="seg-btn${state.chainView === 'both' ? ' active' : ''}" data-chain-view="both">Both (Side-by-Side)</button>
              <button type="button" class="seg-btn${state.chainView === 'code' ? ' active' : ''}" data-chain-view="code">Theoretical (Code)</button>
            </div>
          </div>

          ${versionSummary}

          <div class="timeline-box">
            <div class="timeline-header">
              <span>Hit-by-Hit Timeline${chain.distanceModel ? ` (at ${dist.toFixed(1)} tiles · ${esc(chain.distanceModel.formula)})` : ''}</span>
              <div class="timeline-legend">
                <span class="legend-item"><span class="dot dot-delay"></span>Declare delay (+0.35s)</span>
                <span class="legend-item"><span class="dot dot-hit"></span>Damage tick</span>
                <span class="legend-item"><span class="dot dot-ailment"></span>Ailment hit</span>
                <span class="legend-item"><span class="dot dot-lock"></span>Control lock</span>
              </div>
            </div>
            ${timelineRows.join('')}
          </div>

          <div class="table-wrap">
            <table class="timing-table">
              <thead>
                <tr>
                  <th>Tick</th>
                  ${showRaid ? '<th>Raid (+0.35s)</th><th>Real (+0.70s)</th>' : ''}
                  ${showCode ? '<th>Code (Raw)</th>' : ''}
                  <th>Δ Prev</th>
                  <th>Share (DPS % · ${myth && chain.dpsMyth != null ? 'Myth' : '5★'})</th>
                  <th>Effects / Notes</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
          </div>

          ${chain.notes && chain.notes.length ? `<ul class="notes-list">${chain.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
          <div class="source-foot">Action: <code>${esc(chain.actionName)}</code> · Source: <code>${esc(chain.sourceFile)}</code></div>
        </div>
      </article>`;
  }

  function renderWeaponSkillCard(hero, loadout, dist, myth) {
    const ws = loadout.weaponSkill;
    const collapsed = state.collapsed.ws;
    if (!ws) {
      return `
        <article class="action-card unavailable-card${collapsed ? ' is-collapsed' : ''}" data-section-card="ws">
          <div class="action-head-bar" data-toggle-section="ws">
            <div class="action-head-left">
              <div class="action-kicker">Weapon Skill</div>
              <h3>No Exclusive Weapon</h3>
            </div>
            <div class="action-head-right">
              <button type="button" class="collapse-btn" data-toggle-section="ws" aria-expanded="${!collapsed}">
                <span class="collapse-chevron">▾</span> ${collapsed ? 'Expand' : 'Collapse'}
              </button>
            </div>
          </div>
          <div class="action-body">
            <p class="subnote" style="margin:0">${esc(hero.name)} does not have a dedicated Exclusive Weapon Skill in game data 3.58.0.</p>
          </div>
        </article>`;
    }

    const ticks = resolveTicks(ws, dist);
    const first = ticks[0];
    const last = ticks[ticks.length - 1];
    const totalDps = myth && ws.dpsMyth != null ? ws.dpsMyth : ws.dpsBase;
    const maxScale = Math.max(last.resolvedTime, ws.controlDuration, ws.totalDuration, 1.0) * 1.08;

    const tableRows = ticks.map((t, idx) => {
      const prev = idx > 0 ? ticks[idx - 1].resolvedTime : null;
      const delta = prev == null ? '—' : fmtDelta(t.resolvedTime - prev);
      const dpsVal = myth && t.dpsMyth != null ? t.dpsMyth : t.dpsBase;
      return `
        <tr>
          <td class="num">#${t.hit}</td>
          <td class="num col-code">${fmtSec(t.resolvedTime)}</td>
          <td>${delta}</td>
          <td class="num">${t.sharePct}% (${fmtPct(dpsVal)})</td>
          <td>${esc(t.effect || '—')}</td>
        </tr>`;
    }).join('');

    return `
      <article class="action-card${collapsed ? ' is-collapsed' : ''}" data-section-card="ws">
        <div class="action-head-bar" data-toggle-section="ws">
          <div class="action-head-left">
            <div class="action-kicker">Weapon Skill · ${esc(loadout.weaponName)}</div>
            <h3>
              ${esc(ws.name)}
              ${ws.ailment && ws.ailment !== 'None' ? `<span class="tag-pill tag-ailment">Inflicts ${esc(ws.ailment)}</span>` : ''}
              <span class="tag-pill tag-type">${esc(ws.damageType)}</span>
            </h3>
          </div>
          <div class="action-head-right">
            <span class="collapse-summary">${ticks.length} hit${ticks.length > 1 ? 's' : ''} · <strong>${fmtSec(first.resolvedTime)}</strong>${ticks.length > 1 ? ` → ${fmtSec(last.resolvedTime)}` : ''}</span>
            <button type="button" class="collapse-btn" data-toggle-section="ws" aria-expanded="${!collapsed}">
              <span class="collapse-chevron">▾</span> ${collapsed ? 'Expand' : 'Collapse'}
            </button>
          </div>
        </div>

        <div class="action-body">
          <div class="action-subbar">
            <span class="action-code">No chain declare delay (starts at 0.00s)</span>
          </div>

          <div class="kpi-row">
            <div class="kpi highlight"><span class="kpi-label">First Hit</span><span class="kpi-value">${fmtSec(first.resolvedTime)}</span></div>
            <div class="kpi"><span class="kpi-label">Last Hit</span><span class="kpi-value">${fmtSec(last.resolvedTime)}</span><span class="kpi-sub">${ticks.length} hit${ticks.length > 1 ? 's' : ''} total</span></div>
            <div class="kpi"><span class="kpi-label">Control Lock</span><span class="kpi-value">${fmtSec(ws.controlDuration)}</span><span class="kpi-sub">ActionDuration</span></div>
            <div class="kpi"><span class="kpi-label">Total DPS (${myth && ws.dpsMyth != null ? 'Myth' : 'Lv.5'})</span><span class="kpi-value">${fmtPct(totalDps)}</span><span class="kpi-sub">Ailment gauge: ${esc(ws.ailmentGauge)}</span></div>
          </div>

          <div class="timeline-box">
            <div class="timeline-header">
              <span>Weapon Skill Hit Timeline${ws.distanceModel ? ` (at ${dist.toFixed(1)} tiles · ${esc(ws.distanceModel.formula)})` : ''}</span>
              <div class="timeline-legend">
                <span class="legend-item"><span class="dot dot-hit"></span>Hit tick</span>
                <span class="legend-item"><span class="dot dot-lock"></span>Control lock</span>
              </div>
            </div>
            ${renderTimelineTrack({
              label: 'Weapon Skill (from button press = 0.00s)',
              rightLabel: `${ticks.length} hit${ticks.length > 1 ? 's' : ''} · ${fmtSec(first.resolvedTime)}${ticks.length > 1 ? ` → ${fmtSec(last.resolvedTime)}` : ''}`,
              ticks,
              maxTime: maxScale,
              delayOffset: 0,
              controlDuration: ws.controlDuration,
              showDelayBand: false
            })}
          </div>

          <div class="table-wrap">
            <table class="timing-table">
              <thead>
                <tr>
                  <th>Tick</th>
                  <th>Hit Time</th>
                  <th>Δ Prev</th>
                  <th>Share (DPS %)</th>
                  <th>Effects / Notes</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
          </div>

          ${ws.notes && ws.notes.length ? `<ul class="notes-list">${ws.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
          <div class="source-foot">Action: <code>${esc(ws.actionName)}</code> · Source: <code>${esc(ws.sourceFile)}</code></div>
        </div>
      </article>`;
  }

  function renderLeaderSkillCard(hero, loadout, dist) {
    const ls = loadout.leaderSkill;
    const collapsed = state.collapsed.ls;

    if (!ls || !ls.available) {
      return `
        <article class="action-card unavailable-card${collapsed ? ' is-collapsed' : ''}" data-section-card="ls">
          <div class="action-head-bar" data-toggle-section="ls">
            <div class="action-head-left">
              <div class="action-kicker">Leader Skill (Myth)</div>
              <h3>Not Available</h3>
            </div>
            <div class="action-head-right">
              <span class="collapse-summary">No Myth yet</span>
              <button type="button" class="collapse-btn" data-toggle-section="ls" aria-expanded="${!collapsed}">
                <span class="collapse-chevron">▾</span> ${collapsed ? 'Expand' : 'Collapse'}
              </button>
            </div>
          </div>
          <div class="action-body">
            <p class="subnote" style="margin:0">${esc(ls?.note || 'This hero does not have a Myth Leader Skill in 3.58.0.')}</p>
          </div>
        </article>`;
    }

    const ticks = resolveTicks(ls, dist).map((t, idx, arr) => ({ ...t, ailment: idx === arr.length - 1 }));
    const firstHit = ticks[0].resolvedTime;
    const lastHit = ticks[ticks.length - 1].resolvedTime;
    const maxScale = Math.max(ls.totalDuration, lastHit, 1.0) * 1.1;

    return `
      <article class="action-card${collapsed ? ' is-collapsed' : ''}" data-section-card="ls">
        <div class="action-head-bar" data-toggle-section="ls">
          <div class="action-head-left">
            <div class="action-kicker">Leader Skill (Myth)</div>
            <h3>
              ${esc(ls.name)}
              <span class="tag-pill tag-myth">Myth Only</span>
              <span class="tag-pill tag-type">${esc(ls.damageType)}</span>
              <span class="tag-pill tag-buff">${esc(ls.raidBuff)}</span>
            </h3>
          </div>
          <div class="action-head-right">
            <span class="collapse-summary">Hit: <strong>${fmtSec(firstHit)}</strong>${ticks.length > 1 ? ` → ${fmtSec(lastHit)}` : ''}</span>
            <button type="button" class="collapse-btn" data-toggle-section="ls" aria-expanded="${!collapsed}">
              <span class="collapse-chevron">▾</span> ${collapsed ? 'Expand' : 'Collapse'}
            </button>
          </div>
        </div>

        <div class="action-body">
          <div class="action-subbar">
            <span class="action-code">No +0.35s chain delay (cut-in pauses battle clock)</span>
          </div>

          <div class="kpi-row">
            <div class="kpi highlight"><span class="kpi-label">${ticks.length > 1 ? 'First Hit' : 'Hit Time'}</span><span class="kpi-value">${fmtSec(firstHit)}</span><span class="kpi-sub">${ticks.length > 1 ? `Last: ${fmtSec(lastHit)} (${ticks.length} hits)` : 'After SkillCut ends'}</span></div>
            <div class="kpi"><span class="kpi-label">Control Lock</span><span class="kpi-value">${fmtSec(ls.controlDuration)}</span><span class="kpi-sub">Total ${fmtSec(ls.totalDuration)}</span></div>
            <div class="kpi"><span class="kpi-label">Total DPS</span><span class="kpi-value">${fmtPct(ls.dpsMyth)}</span><span class="kpi-sub">Full-map AoE</span></div>
            <div class="kpi"><span class="kpi-label">Cut-In Length</span><span class="kpi-value">${ls.cutInDuration.toFixed(1)}s</span><span class="kpi-sub">Battle timer paused</span></div>
          </div>

          <div class="timeline-box">
            <div class="timeline-header">
              <span>Leader Skill Hit Timeline (in-game clock after cut-in)</span>
              <div class="timeline-legend">
                <span class="legend-item"><span class="dot dot-ailment"></span>Hit impact</span>
                <span class="legend-item"><span class="dot dot-lock"></span>Control lock</span>
              </div>
            </div>
            ${renderTimelineTrack({
              label: 'Myth Leader Skill (ActionState = 0.00s)',
              rightLabel: ticks.length > 1 ? `${ticks.length} hits · ${fmtSec(firstHit)} → ${fmtSec(lastHit)}` : `Hits at ${fmtSec(firstHit)} · Control lock ${fmtSec(ls.controlDuration)}`,
              ticks,
              maxTime: maxScale,
              delayOffset: 0,
              controlDuration: ls.controlDuration,
              showDelayBand: false
            })}
          </div>

          <div class="table-wrap">
            <table class="timing-table">
              <thead>
                <tr>
                  <th>Tick</th>
                  <th>Hit Time</th>
                  <th>Δ Prev</th>
                  <th>Share (DPS %)</th>
                  <th>Effects / Notes</th>
                </tr>
              </thead>
              <tbody>
                ${ticks.map((t, idx) => {
                  const prev = idx > 0 ? ticks[idx - 1].resolvedTime : null;
                  const delta = prev == null ? '—' : fmtDelta(t.resolvedTime - prev);
                  const sh = t.sharePct != null ? t.sharePct : Math.round((1000 / ticks.length)) / 10;
                  return `
                    <tr class="${t.ailment ? 'ailment-row' : ''}">
                      <td class="num">#${t.hit}</td>
                      <td class="num col-raid">${fmtSec(t.resolvedTime)}</td>
                      <td>${delta}</td>
                      <td class="num">${sh}% (${fmtPct(t.dpsMyth)})</td>
                      <td>${esc(t.effect)}</td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>

          ${ls.notes && ls.notes.length ? `<ul class="notes-list">${ls.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
          <div class="source-foot">Action: <code>${esc(ls.actionName)}</code> · Source: <code>${esc(ls.sourceFile)}</code></div>
        </div>
      </article>`;
  }

  function renderNormalAttackCard(hero, loadout, dist) {
    const na = loadout.normalAttack;
    const collapsed = state.collapsed.normal;
    if (!na || !na.ticks || !na.ticks.length) {
      return '';
    }

    const ticks = resolveTicks(na, dist);
    const first = ticks[0];
    const last = ticks[ticks.length - 1];
    const totalPct = na.totalComboDpsPct || ticks.reduce((s, t) => s + (t.dpsPct || 0), 0);
    const maxScale = Math.max(na.cycleDuration || 0.5, last.resolvedTime, 0.5) * 1.1;

    const summaryText = na.mode === 'Continuous'
      ? `Continuous · <strong>${na.cycleDuration.toFixed(3)}s</strong>/hit${na.fireRate ? ` (~${na.fireRate}/s)` : ''}`
      : `${ticks.length} hit${ticks.length > 1 ? 's' : ''} · <strong>${fmtSec(na.cycleDuration)}</strong> cycle`;

    const tableRows = ticks.map((t, idx) => {
      const prev = idx > 0 ? ticks[idx - 1].resolvedTime : null;
      const delta = prev == null ? '—' : fmtDelta(t.resolvedTime - prev);
      const share = totalPct > 0 && t.dpsPct ? Math.round((t.dpsPct / totalPct) * 1000) / 10 : null;
      const dmgLabel = t.dpsPct != null
        ? (share != null && ticks.length > 1 ? `${share}% (${fmtPct(t.dpsPct)})` : fmtPct(t.dpsPct))
        : '—';
      return `
        <tr>
          <td class="num">#${t.hit}</td>
          <td>${esc(t.stage)}</td>
          <td class="num col-code">${fmtSec(t.resolvedTime)}</td>
          <td>${delta}</td>
          <td class="num">${dmgLabel}</td>
          <td>${esc(t.effect || '—')}</td>
        </tr>`;
    }).join('');

    const secHtml = na.secondary && na.secondary.length ? `
      <div class="secondary-block">
        <div class="secondary-title">Secondary / Role &amp; Myth Normal Abilities</div>
        <div class="table-wrap">
          <table class="timing-table">
            <thead>
              <tr>
                <th>Ability</th>
                <th>Hit Time(s)</th>
                <th>Cooldown</th>
                <th>Duration</th>
                <th>Damage %</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              ${na.secondary.map(s => `
                <tr>
                  <td><strong>${esc(s.name)}</strong> ${s.isMyth ? '<span class="tag-pill tag-myth">Myth</span>' : ''}</td>
                  <td class="num col-code">${s.hitTimes.map(fmtSec).join(', ')}</td>
                  <td class="num">${s.cooltime != null ? `${s.cooltime}s` : '—'}</td>
                  <td>${fmtSec(s.duration)}</td>
                  <td class="num">${s.dpsPct != null ? fmtPct(s.dpsPct) : 'Utility'}</td>
                  <td>${s.buff ? `<span class="tag-pill tag-buff">${esc(s.buff)}</span>` : esc(s.damageType)}</td>
                </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>` : '';

    return `
      <article class="action-card${collapsed ? ' is-collapsed' : ''}" data-section-card="normal">
        <div class="action-head-bar" data-toggle-section="normal">
          <div class="action-head-left">
            <div class="action-kicker">Normal Attack · ${esc(loadout.weaponName)}</div>
            <h3>
              ${esc(na.mode)} Attack
              <span class="tag-pill tag-type">${esc(na.damageType)}</span>
              ${na.stageCount > 1 ? `<span class="tag-pill tag-chain">${na.stageCount}-stage combo</span>` : ''}
              ${na.secondary && na.secondary.length ? `<span class="tag-pill tag-buff">+${na.secondary.length} Secondary / Role</span>` : ''}
            </h3>
          </div>
          <div class="action-head-right">
            <span class="collapse-summary">${summaryText}</span>
            <button type="button" class="collapse-btn" data-toggle-section="normal" aria-expanded="${!collapsed}">
              <span class="collapse-chevron">▾</span> ${collapsed ? 'Expand' : 'Collapse'}
            </button>
          </div>
        </div>

        <div class="action-body">
          <div class="kpi-row">
            <div class="kpi highlight"><span class="kpi-label">${na.mode === 'Continuous' ? 'Hit Interval' : 'First Hit'}</span><span class="kpi-value">${na.mode === 'Continuous' ? `${na.cycleDuration.toFixed(3)}s` : fmtSec(first.resolvedTime)}</span><span class="kpi-sub">${na.mode === 'Continuous' && na.fireRate ? `~${na.fireRate} hits/sec` : `${esc(na.mode)} mode`}</span></div>
            <div class="kpi"><span class="kpi-label">Cycle Length</span><span class="kpi-value">${fmtSec(na.cycleDuration)}</span><span class="kpi-sub">${ticks.length} hit${ticks.length > 1 ? 's' : ''} / cycle</span></div>
            <div class="kpi"><span class="kpi-label">Cycle Damage %</span><span class="kpi-value">${totalPct ? fmtPct(totalPct) : '—'}</span><span class="kpi-sub">Total DPS modifier</span></div>
            <div class="kpi"><span class="kpi-label">Damage Type</span><span class="kpi-value">${esc(na.damageType)}</span><span class="kpi-sub">${na.distanceModel ? `Proj ${na.distanceModel.speed}t/s` : 'Direct / Melee'}</span></div>
          </div>

          ${na.mode !== 'Continuous' ? `
            <div class="timeline-box">
              <div class="timeline-header">
                <span>Normal Attack Combo Timeline${na.distanceModel ? ` (at ${dist.toFixed(1)} tiles · ${esc(na.distanceModel.formula)})` : ''}</span>
                <div class="timeline-legend">
                  <span class="legend-item"><span class="dot dot-hit"></span>Normal hit</span>
                  <span class="legend-item"><span class="dot dot-lock"></span>Full cycle (${fmtSec(na.cycleDuration)})</span>
                </div>
              </div>
              ${renderTimelineTrack({
                label: `${na.mode} sequence (from 0.00s)`,
                rightLabel: `${ticks.length} hit${ticks.length > 1 ? 's' : ''} · cycle ${fmtSec(na.cycleDuration)}`,
                ticks,
                maxTime: maxScale,
                delayOffset: 0,
                controlDuration: na.cycleDuration,
                showDelayBand: false
              })}
            </div>` : ''}

          <div class="table-wrap">
            <table class="timing-table">
              <thead>
                <tr>
                  <th>Hit</th>
                  <th>Stage</th>
                  <th>Time</th>
                  <th>Δ Prev</th>
                  <th>Damage % (DPS)</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>${tableRows}</tbody>
            </table>
          </div>

          ${secHtml}

          ${na.notes && na.notes.length ? `<ul class="notes-list">${na.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
          <div class="source-foot">Actions: ${na.actionNames.map(a => `<code>${esc(a)}</code>`).join(', ')}</div>
        </div>
      </article>`;
  }

  function renderWorkspace() {
    if (!state.selectedIds.length) {
      els.timingWorkspace.hidden = true;
      els.emptyWorkspace.hidden = false;
      return;
    }

    els.timingWorkspace.hidden = false;
    els.emptyWorkspace.hidden = true;

    if (!state.selectedIds.includes(state.activeHeroId)) {
      state.activeHeroId = state.selectedIds[0];
    }

    renderTeamChainOverview();

    els.heroTabs.innerHTML = state.selectedIds.map(id => {
      const hero = getHero(id);
      const active = id === state.activeHeroId;
      return `
        <button type="button" class="hero-tab${active ? ' active' : ''}" role="tab" aria-selected="${active}" data-tab-hero="${hero.id}">
          <img src="${esc(getHeroSprite(hero))}" alt="">
          <span>${esc(hero.name)}</span>
        </button>`;
    }).join('');

    els.heroTabs.querySelectorAll('[data-tab-hero]').forEach(tab => {
      tab.addEventListener('click', () => selectActiveHero(Number(tab.dataset.tabHero)));
    });

    const hero = getHero(state.activeHeroId);
    const loadout = getLoadout(hero);
    const myth = isMythMode(hero);
    const dist = getDistance(hero, loadout);
    const activeDistModel = getActiveDistanceModel(loadout);

    const loadoutControl = hero.loadouts.length > 1 ? `
      <div class="control-group">
        <span class="control-label">EX Weapon</span>
        <div class="seg-group" role="group" aria-label="Choose EX weapon">
          ${hero.loadouts.map(l => `
            <button type="button" class="seg-btn${l.id === loadout.id ? ' active' : ''}" data-loadout="${esc(l.id)}">${esc(l.label)}</button>
          `).join('')}
        </div>
      </div>` : '';

    const mythControl = hero.hasMyth ? `
      <div class="control-group">
        <span class="control-label">Form</span>
        <div class="seg-group" role="group" aria-label="Hero progression form">
          <button type="button" class="seg-btn${myth ? ' active' : ''}" data-myth="1">Myth</button>
          <button type="button" class="seg-btn${!myth ? ' active' : ''}" data-myth="0">5★ Base</button>
        </div>
      </div>` : '';

    const allCollapsed = state.collapsed.chain && state.collapsed.ws && state.collapsed.ls && state.collapsed.normal;
    const sectionBatchControl = `
      <div class="control-group">
        <button type="button" class="btn-ghost" id="toggle-all-sections">${allCollapsed ? 'Expand all skills' : 'Collapse all skills'}</button>
      </div>`;

    const tileVisHtml = activeDistModel ? renderTileVisualizer(hero, loadout, dist) : '';

    els.heroPanel.innerHTML = `
      <div class="hero-banner">
        <div class="hero-banner-left">
          <div class="hero-banner-sprite">
            <img src="${esc(getHeroSprite(hero))}" alt="${esc(hero.name)} pixel sprite">
          </div>
          <div class="hero-banner-title">
            <h2>${esc(hero.name)}</h2>
            <div class="hero-banner-badges">
              <span class="el-badge el-${esc(hero.element)}">${esc(hero.element)}</span>
              <span class="tag-pill tag-type">${esc(hero.role)}</span>
              <span class="tag-pill tag-chain">${esc(loadout.chainSkill.trigger)} → ${esc(loadout.chainSkill.connect)}</span>
              ${hero.hasMyth ? '<span class="tag-pill tag-myth">Myth Leader Skill</span>' : '<span class="tag-pill tag-type">No Myth Yet</span>'}
            </div>
          </div>
        </div>
        <div class="hero-banner-right">
          ${loadout.weaponImage ? `
            <div class="weapon-chip">
              <img src="${esc(loadout.weaponImage)}" alt="">
              <span><strong>${esc(loadout.weaponName)}</strong></span>
            </div>` : `
            <div class="weapon-chip"><span><strong>${esc(loadout.weaponName)}</strong></span></div>`}
        </div>
      </div>

      <div class="panel-controls">
        <div class="controls-top-row">
          <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center">
            ${loadoutControl}
            ${mythControl}
          </div>
          ${sectionBatchControl}
        </div>
        ${tileVisHtml}
      </div>

      <div id="hero-actions">
        ${renderChainCard(hero, loadout, dist, myth)}
        ${renderWeaponSkillCard(hero, loadout, dist, myth)}
        ${renderLeaderSkillCard(hero, loadout, dist)}
        ${renderNormalAttackCard(hero, loadout, dist)}
      </div>
    `;

    function bindActionEvents() {
      els.heroPanel.querySelectorAll('[data-chain-view]').forEach(btn => {
        btn.addEventListener('click', e => {
          e.stopPropagation();
          state.chainView = btn.dataset.chainView;
          renderWorkspace();
        });
      });

      els.heroPanel.querySelectorAll('[data-toggle-section]').forEach(el => {
        el.addEventListener('click', e => {
          e.stopPropagation();
          const sec = el.dataset.toggleSection;
          state.collapsed[sec] = !state.collapsed[sec];
          renderWorkspace();
        });
      });
    }

    bindActionEvents();

    const toggleAllBtn = document.getElementById('toggle-all-sections');
    if (toggleAllBtn) {
      toggleAllBtn.addEventListener('click', () => {
        const next = !(state.collapsed.chain && state.collapsed.ws && state.collapsed.ls && state.collapsed.normal);
        state.collapsed.chain = next;
        state.collapsed.ws = next;
        state.collapsed.ls = next;
        state.collapsed.normal = next;
        renderWorkspace();
      });
    }

    els.heroPanel.querySelectorAll('[data-loadout]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.loadoutByHero[hero.id] = btn.dataset.loadout;
        delete state.distanceByHero[hero.id];
        renderAll();
      });
    });

    els.heroPanel.querySelectorAll('[data-myth]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.mythToggle[hero.id] = btn.dataset.myth === '1';
        renderAll();
      });
    });

    function applyDistanceUpdate(newDist) {
      state.distanceByHero[hero.id] = newDist;
      const slider = document.getElementById('distance-slider');
      const readout = document.getElementById('distance-readout');
      const pill = document.getElementById('distance-travel-pill');
      const beam = document.getElementById('tile-beam');
      const boss = document.getElementById('tile-boss');
      const actionsBox = document.getElementById('hero-actions');

      if (slider) slider.value = String(newDist);
      if (readout) readout.textContent = `${newDist.toFixed(1)} tiles`;
      if (activeDistModel) {
        const maxTiles = Math.ceil(activeDistModel.maxDistance || 7);
        const clamped = Math.min(maxTiles, Math.max(0, newDist));
        const bossPct = Math.min(96, Math.max(6, (clamped / maxTiles) * 100));
        const sampleTravel = computeTravelOffset(activeDistModel, clamped, { scalesWithDistance: true });
        if (pill) pill.textContent = `${describeRangeLabel(newDist)} · +${sampleTravel.toFixed(2)}s travel`;
        if (beam) beam.style.width = `calc(${bossPct}% - 28px)`;
        if (boss) boss.style.left = `${bossPct}%`;
        els.heroPanel.querySelectorAll('.tile-cell').forEach(cell => {
          const tIdx = Number(cell.dataset.snapTile);
          cell.classList.toggle('in-span', tIdx <= Math.ceil(clamped) && clamped > 0);
        });
        els.heroPanel.querySelectorAll('[data-preset-dist]').forEach(b => {
          b.classList.toggle('active', Math.abs(newDist - Number(b.dataset.presetDist)) < 0.01);
        });
      }

      if (actionsBox) {
        actionsBox.innerHTML =
          renderChainCard(hero, loadout, newDist, myth) +
          renderWeaponSkillCard(hero, loadout, newDist, myth) +
          renderLeaderSkillCard(hero, loadout, newDist) +
          renderNormalAttackCard(hero, loadout, newDist);
        bindActionEvents();
      }
      renderTeamChainOverview();
      renderHeroGrid();
    }

    const slider = document.getElementById('distance-slider');
    if (slider) {
      slider.addEventListener('input', () => applyDistanceUpdate(Number(slider.value)));
    }

    els.heroPanel.querySelectorAll('[data-preset-dist]').forEach(btn => {
      btn.addEventListener('click', () => applyDistanceUpdate(Number(btn.dataset.presetDist)));
    });

    els.heroPanel.querySelectorAll('[data-snap-tile]').forEach(cell => {
      cell.addEventListener('click', () => applyDistanceUpdate(Number(cell.dataset.snapTile)));
    });
  }

  function renderAll() {
    renderTeamBar();
    renderHeroGrid();
    renderWorkspace();
  }

  async function init() {
    try {
      const res = await fetch('data/raid-db.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      state.data = await res.json();

      // Populate element dropdown
      const elements = [...new Set(state.data.heroes.map(h => h.element))].sort();
      elements.forEach(el => {
        const opt = document.createElement('option');
        opt.value = el;
        opt.textContent = el;
        els.elementFilter.append(opt);
      });

      // Restore deep-linked heroes (?heroes=368,647) or default to Beth (368)
      const params = new URLSearchParams(location.search);
      const fromUrl = (params.get('heroes') || '')
        .split(',')
        .map(s => Number(s.trim()))
        .filter(id => state.data.heroes.some(h => h.id === id))
        .slice(0, MAX_SELECTED);

      if (fromUrl.length) {
        state.selectedIds = fromUrl;
        state.activeHeroId = fromUrl[0];
      } else {
        const defaultHero = state.data.heroes.find(h => h.id === 368) || state.data.heroes[0];
        if (defaultHero) {
          state.selectedIds = [defaultHero.id];
          state.activeHeroId = defaultHero.id;
        }
      }

      els.heroSearch.addEventListener('input', renderHeroGrid);
      els.elementFilter.addEventListener('change', renderHeroGrid);
      els.tierFilter.addEventListener('change', renderHeroGrid);
      els.triggerFilter.addEventListener('change', renderHeroGrid);

      els.toggleRosterBtn.addEventListener('click', () => {
        state.rosterOpen = !state.rosterOpen;
        renderTeamBar();
      });

      els.clearTeamBtn.addEventListener('click', () => {
        state.selectedIds = [];
        state.activeHeroId = null;
        setStatus('');
        syncUrl();
        renderAll();
      });

      renderAll();
    } catch (err) {
      els.heroGrid.innerHTML = `<p class="status-msg">Could not load Raid DB data (${esc(err.message)}).</p>`;
    }
  }

  init();
})();
