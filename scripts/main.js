const MODULE_ID = "mjp-outdoor-day-night";
const FLAG_OUTDOOR = "isOutdoor";
const FLAG_MOONLIGHT = "hasMoonlight";
const SETTING_SCHEDULE = "hourlySchedule";
const MENU_SCHEDULE = "configureSchedule";

let isApplying = false;
let wasPitchBlack = false;

const KEYFRAMES = [
  { hour: 0,  darkness: 0.88, color: "#2b436b", moonlightSight: 45 },
  { hour: 5,  darkness: 0.88, color: "#2b436b", moonlightSight: 45 },
  { hour: 6,  darkness: 0.50, color: "#c97a53", moonlightSight: 120 },
  { hour: 8,  darkness: 0.00, color: "#ffffff", moonlightSight: null },
  { hour: 17, darkness: 0.05, color: "#ffdfb3", moonlightSight: null },
  { hour: 19, darkness: 0.55, color: "#b85d4b", moonlightSight: 120 },
  { hour: 20, darkness: 0.88, color: "#2b436b", moonlightSight: 45 },
  { hour: 24, darkness: 0.88, color: "#2b436b", moonlightSight: 45 }
];

function hexToRgb(hex) {
  const clean = (hex || "#000000").replace("#", "");
  const num = parseInt(clean, 16) || 0;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function lerpColor(hexA, hexB, t) {
  const [r1, g1, b1] = hexToRgb(hexA);
  const [r2, g2, b2] = hexToRgb(hexB);
  const r = Math.round(r1 + (r2 - r1) * t);
  const g = Math.round(g1 + (g2 - g1) * t);
  const b = Math.round(b1 + (b2 - b1) * t);
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function interpolateKeyframe(hour) {
  for (let i = 0; i < KEYFRAMES.length - 1; i++) {
    const start = KEYFRAMES[i];
    const end = KEYFRAMES[i + 1];
    if (hour >= start.hour && hour <= end.hour) {
      const span = end.hour - start.hour || 1;
      const t = (hour - start.hour) / span;
      const darkness = Number((start.darkness + (end.darkness - start.darkness) * t).toFixed(2));
      const color = lerpColor(start.color, end.color, t);
      const s1 = start.moonlightSight ?? 1000;
      const s2 = end.moonlightSight ?? 1000;
      const sight = Math.round(s1 + (s2 - s1) * t);
      return {
        hour,
        darkness,
        color,
        moonlightSight: sight >= 950 ? "" : sight
      };
    }
  }
  return { hour, darkness: 0, color: "#ffffff", moonlightSight: "" };
}

function buildDefaultHourlySchedule() {
  const rows = [];
  for (let h = 1; h <= 24; h++) {
    rows.push(interpolateKeyframe(h));
  }
  return rows;
}

const DEFAULT_HOURLY_SCHEDULE = buildDefaultHourlySchedule();

function getHourlySchedule() {
  try {
    const saved = game.settings.get(MODULE_ID, SETTING_SCHEDULE);
    if (Array.isArray(saved) && saved.length === 24) {
      return saved.map((row, idx) => ({
        hour: idx + 1,
        darkness: Math.min(1, Math.max(0, Number(row.darkness ?? 0))),
        color: /^#[0-9a-fA-F]{6}$/.test(row.color) ? row.color : "#ffffff",
        moonlightSight: row.moonlightSight === "" || row.moonlightSight === null || row.moonlightSight === undefined
          ? null
          : Math.max(0, Number(row.moonlightSight))
      }));
    }
  } catch (err) {
    console.warn(`${MODULE_ID} | Failed to read hourly schedule, using default.`, err);
  }
  return DEFAULT_HOURLY_SCHEDULE.map(r => ({
    ...r,
    moonlightSight: r.moonlightSight === "" ? null : Number(r.moonlightSight)
  }));
}

function getLightingForHour(hour, hasMoonlight) {
  const schedule = getHourlySchedule();
  const h = ((hour % 24) + 24) % 24;
  const noMoonlight = !hasMoonlight;

  const lowerHour = Math.floor(h);
  const upperHour = lowerHour + 1;
  const t = h - lowerHour;

  const start = lowerHour === 0 ? schedule[23] : schedule[lowerHour - 1];
  const end = schedule[upperHour - 1];

  const isNightSpan = start.darkness >= 0.85 && end.darkness >= 0.85;
  if (noMoonlight && isNightSpan) {
    return {
      darkness: 1,
      color: "#000000",
      moonlightSight: 0,
      isPitchBlackNight: true
    };
  }

  const startDark = noMoonlight && start.darkness >= 0.85 ? 1 : start.darkness;
  const endDark   = noMoonlight && end.darkness >= 0.85 ? 1 : end.darkness;
  const darkness  = Number((startDark + (endDark - startDark) * t).toFixed(3));
  const color     = lerpColor(start.color, end.color, t);

  const s1 = noMoonlight && start.darkness >= 0.85 ? 0 : (start.moonlightSight ?? 1000);
  const s2 = noMoonlight && end.darkness >= 0.85 ? 0 : (end.moonlightSight ?? 1000);
  const sight = Math.round(s1 + (s2 - s1) * t);

  return {
    darkness,
    color,
    moonlightSight: sight >= 950 ? null : sight,
    isPitchBlackNight: noMoonlight && darkness >= 0.94
  };
}

function getCurrentHour() {
  const worldTime = game.time.worldTime ?? 0;
  const timeOfDay = ((worldTime % 86400) + 86400) % 86400;
  return timeOfDay / 3600;
}

function isTokenIndoors(token, scene) {
  if (!scene?.regions) return false;
  for (const region of scene.regions) {
    if (region.name?.toLowerCase().includes("indoor")) {
      if (region.tokens?.has(token) || token.regions?.has(region)) return true;
    }
  }
  return false;
}

async function ensureIndoorRegionsDark(scene) {
  for (const region of scene.regions) {
    if (!region.name?.toLowerCase().includes("indoor")) continue;
    const hasDarknessBehavior = region.behaviors?.some(b => b.type === "adjustDarknessLevel");
    if (!hasDarknessBehavior) {
      await region.createEmbeddedDocuments("RegionBehavior", [{
        name: "Indoor Darkness",
        type: "adjustDarknessLevel",
        system: { mode: 0, modifier: 1 }
      }]);
    }
  }
}

async function silentFogReset() {
  if (!canvas?.fog) return;
  const origInfo = ui.notifications.info.bind(ui.notifications);
  ui.notifications.info = () => {};
  try {
    await canvas.fog.reset();
  } finally {
    ui.notifications.info = origInfo;
  }
}

async function applyOutdoorLighting(scene) {
  if (!game.user.isGM || !scene || isApplying) return;
  if (!scene.getFlag(MODULE_ID, FLAG_OUTDOOR)) return;

  isApplying = true;
  try {
    await ensureIndoorRegionsDark(scene);

    const hasMoonlight = Boolean(scene.getFlag(MODULE_ID, FLAG_MOONLIGHT));
    const hour = getCurrentHour();
    const state = getLightingForHour(hour, hasMoonlight);
    const globalLightOn = !state.isPitchBlackNight;

    await scene.update({
      "tokenVision": true,
      "fog.exploration": !state.isPitchBlackNight,
      "fog.colors.explored": state.isPitchBlackNight ? "#000000" : null,
      "fog.colors.unexplored": "#000000",
      "environment.darknessLevel": state.darkness,
      "environment.darkness.hue": state.color,
      "environment.globalLight.enabled": globalLightOn,
      "environment.globalLight.darkness.max": 1,
      "environment.cycle": false
    }, { diff: true });

    if (state.isPitchBlackNight && canvas?.scene?.id === scene.id && !wasPitchBlack) {
      await silentFogReset();
    }
    wasPitchBlack = state.isPitchBlackNight;

    const tokenUpdates = [];
    for (const token of scene.tokens) {
      const darkvision = token.actor?.system?.attributes?.senses?.darkvision ?? 0;
      const indoors = isTokenIndoors(token, scene);

      let targetRange;
      if (indoors || state.isPitchBlackNight) {
        targetRange = darkvision;
      } else if (state.moonlightSight === null) {
        targetRange = Math.max(darkvision, 1000);
      } else {
        targetRange = Math.max(darkvision, state.moonlightSight);
      }

      const targetVisionMode = darkvision > 0 ? "darkvision" : "basic";
      const needsUpdate = token.sight.range !== targetRange
        || !token.sight.enabled
        || token.sight.visionMode !== targetVisionMode;

      if (needsUpdate) {
        tokenUpdates.push({
          _id: token.id,
          "sight.enabled": true,
          "sight.visionMode": targetVisionMode,
          "sight.range": targetRange
        });
      }
    }

    if (tokenUpdates.length > 0) {
      await scene.updateEmbeddedDocuments("Token", tokenUpdates);
    }
  } finally {
    isApplying = false;
  }
}

class HourlyScheduleConfig extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-schedule-config`,
    tag: "form",
    window: {
      title: "MJP Outdoor Day Night — Hourly Schedule (Hours 1–24)",
      icon: "fa-solid fa-sun",
      resizable: true
    },
    position: {
      width: 560,
      height: 680
    },
    form: {
      handler: HourlyScheduleConfig.onSubmit,
      closeOnSubmit: true
    },
    actions: {
      resetDefault: HourlyScheduleConfig.onResetDefault
    }
  };

  async _renderHTML() {
    const saved = game.settings.get(MODULE_ID, SETTING_SCHEDULE);
    const rows = Array.isArray(saved) && saved.length === 24 ? saved : DEFAULT_HOURLY_SCHEDULE;

    const tableRows = rows.map((row, i) => {
      const hour = i + 1;
      const label = `${String(hour).padStart(2, "0")}:00`;
      const darkness = row.darkness ?? 0;
      const color = row.color || "#ffffff";
      const sight = row.moonlightSight === null || row.moonlightSight === undefined ? "" : row.moonlightSight;

      return `
        <tr>
          <td style="padding: 4px 8px; font-weight: bold;">Hour ${hour} (${label})</td>
          <td style="padding: 4px 8px;">
            <input type="number" name="darkness_${hour}" value="${darkness}" min="0" max="1" step="0.01" style="width: 75px;">
          </td>
          <td style="padding: 4px 8px;">
            <input type="color" name="color_${hour}" value="${color}" style="width: 60px; height: 26px; padding: 0; border: none;">
          </td>
          <td style="padding: 4px 8px;">
            <input type="number" name="sight_${hour}" value="${sight}" min="0" max="1000" step="5" placeholder="Unlimited" style="width: 95px;">
          </td>
        </tr>
      `;
    }).join("");

    const container = document.createElement("div");
    container.style.display = "flex";
    container.style.flexDirection = "column";
    container.style.height = "100%";
    container.style.padding = "10px";
    container.style.gap = "10px";

    container.innerHTML = `
      <p style="margin: 0; font-size: 12px; opacity: 0.85;">
        Configure <strong>Darkness</strong> (0.00 = bright day, 1.00 = pitch black), sky <strong>Color</strong>, and <strong>Moonlight Sight</strong> in feet (leave blank for unlimited daytime vision).
      </p>
      <div style="overflow-y: auto; flex: 1; border: 1px solid var(--color-border-light-tertiary); border-radius: 4px;">
        <table style="width: 100%; border-collapse: collapse; text-align: left;">
          <thead style="position: sticky; top: 0; background: var(--color-bg-header, #222); z-index: 1;">
            <tr>
              <th style="padding: 6px 8px;">Hour</th>
              <th style="padding: 6px 8px;">Darkness (0–1)</th>
              <th style="padding: 6px 8px;">Color</th>
              <th style="padding: 6px 8px;">Moonlight Sight (ft)</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows}
          </tbody>
        </table>
      </div>
      <footer style="display: flex; justify-content: space-between; gap: 8px; padding-top: 6px;">
        <button type="button" data-action="resetDefault">
          <i class="fa-solid fa-rotate-left"></i> Reset to Default Schedule
        </button>
        <button type="submit">
          <i class="fa-solid fa-floppy-disk"></i> Save Schedule
        </button>
      </footer>
    `;

    return container;
  }

  _replaceHTML(result, content) {
    content.replaceChildren(result);
  }

  static async onResetDefault() {
    const fresh = buildDefaultHourlySchedule();
    await game.settings.set(MODULE_ID, SETTING_SCHEDULE, fresh);
    ui.notifications.info("MJP Outdoor Day Night: Schedule reset to default.");
    this.render({ force: true });
    if (canvas?.scene) await applyOutdoorLighting(canvas.scene);
  }

  static async onSubmit(_event, _form, formData) {
    const data = formData.object;
    const updated = [];
    for (let h = 1; h <= 24; h++) {
      const rawDark = parseFloat(data[`darkness_${h}`]);
      const darkness = Number.isFinite(rawDark) ? Math.min(1, Math.max(0, rawDark)) : 0;
      const color = data[`color_${h}`] || "#ffffff";
      const rawSight = data[`sight_${h}`];
      const moonlightSight = rawSight === "" || rawSight === null || rawSight === undefined
        ? ""
        : Math.max(0, Number(rawSight));

      updated.push({ hour: h, darkness, color, moonlightSight });
    }
    await game.settings.set(MODULE_ID, SETTING_SCHEDULE, updated);
    ui.notifications.info("MJP Outdoor Day Night: Hourly schedule saved.");
    if (canvas?.scene) await applyOutdoorLighting(canvas.scene);
  }
}

Hooks.once("init", () => {
  // Detect actual folder id dynamically so Game Settings always resolves the module title instead of "Unmapped"
  const activeId = game.modules.get(MODULE_ID)?.id
    || [...game.modules.values()].find(m => m.title?.includes("Outdoor Day"))?.id
    || MODULE_ID;

  const mod = game.modules.get(activeId);
  if (mod) {
    mod.title = "MJP Outdoor Day Night";
  }

  game.settings.register(activeId, SETTING_SCHEDULE, {
    scope: "world",
    config: false,
    type: Array,
    default: DEFAULT_HOURLY_SCHEDULE
  });

  game.settings.registerMenu(activeId, MENU_SCHEDULE, {
    name: "Hourly Lighting Schedule (Hours 1–24)",
    label: "Configure Hours 1–24",
    hint: "Set Darkness, Color, and Moonlight Sight for every hour from 1 to 24, or reset to the default schedule.",
    icon: "fa-solid fa-clock",
    type: HourlyScheduleConfig,
    restricted: true
  });
});

// Replace any lingering "Unmapped" category label in Foundry v14 SettingsConfig UI
Hooks.on("renderSettingsConfig", (_app, html) => {
  const root = html instanceof HTMLElement ? html : html[0];
  if (!root) return;

  const menuBtn = root.querySelector(`[data-key="${MODULE_ID}.${MENU_SCHEDULE}"]`);
  const section = menuBtn?.closest("section, .tab, .form-group")?.parentElement;
  if (section) {
    const heading = section.querySelector("h2, h3, h4, .category-title");
    if (heading && heading.textContent.trim() === "Unmapped") {
      heading.textContent = "MJP Outdoor Day Night";
    }
  }

  root.querySelectorAll("button, a, span, h2, h3, h4").forEach(el => {
    if (el.childElementCount === 0 && el.textContent.trim() === "Unmapped") {
      el.textContent = "MJP Outdoor Day Night";
    }
  });
});

// Add "Outdoor Dynamic Day/Night" checkbox to Scene Edit -> Basics tab
Hooks.on("renderSceneConfig", (app, html) => {
  const root = html instanceof HTMLElement ? html : html[0];
  if (!root || root.querySelector(`[name="flags.${MODULE_ID}.${FLAG_OUTDOOR}"]`)) return;

  const isOutdoor = Boolean(app.document.getFlag(MODULE_ID, FLAG_OUTDOOR));
  const basicsTab = root.querySelector('.tab[data-tab="basics"]')
    || root.querySelector('[data-tab="basics"]')
    || root.querySelector('.tab.active');
  if (!basicsTab) return;

  const group = document.createElement("div");
  group.className = "form-group";
  group.innerHTML = `
    <label>Outdoor Dynamic Day/Night</label>
    <div class="form-fields">
      <input type="checkbox" name="flags.${MODULE_ID}.${FLAG_OUTDOOR}" ${isOutdoor ? "checked" : ""}>
    </div>
    <p class="hint">Adjusts sunlight/moonlight by world time. Regions named "Indoor" remain dark.</p>
  `;

  const darknessInput = basicsTab.querySelector('[name="environment.darknessLevel"]');
  const darknessGroup = darknessInput?.closest(".form-group");
  if (darknessGroup) {
    darknessGroup.after(group);
  } else {
    basicsTab.appendChild(group);
  }
});

// Add Moonlight toggle button with active graphical outline & ON/OFF tooltip
Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user.isGM) return;

  const lighting = controls.lighting;
  if (!lighting?.tools) return;

  const currentMoonlight = Boolean(canvas?.scene?.getFlag(MODULE_ID, FLAG_MOONLIGHT));

  lighting.tools.toggleMoonlight = {
    name: "toggleMoonlight",
    title: currentMoonlight ? "Moonlight: ON (Click for Pitch-Black Night)" : "Moonlight: OFF (Click for Moonlight)",
    icon: "fa-solid fa-moon",
    order: Object.keys(lighting.tools).length,
    toggle: true,
    active: currentMoonlight,
    visible: Boolean(canvas?.scene?.getFlag(MODULE_ID, FLAG_OUTDOOR)),
    onChange: async (_event, active) => {
      if (!canvas?.scene) return;
      const targetState = typeof active === "boolean"
        ? active
        : !Boolean(canvas.scene.getFlag(MODULE_ID, FLAG_MOONLIGHT));
      if (Boolean(canvas.scene.getFlag(MODULE_ID, FLAG_MOONLIGHT)) !== targetState) {
        await canvas.scene.setFlag(MODULE_ID, FLAG_MOONLIGHT, targetState);
      }
    }
  };
});

Hooks.on("updateWorldTime", async () => {
  if (canvas?.scene) await applyOutdoorLighting(canvas.scene);
});

Hooks.on("updateScene", async (scene, changes) => {
  if (changes.flags?.[MODULE_ID] !== undefined) {
    await applyOutdoorLighting(scene);
    ui.controls?.render({ reset: true });
  }
});

Hooks.on("canvasReady", async (canvas) => {
  wasPitchBlack = false;
  if (canvas?.scene) await applyOutdoorLighting(canvas.scene);
  ui.controls?.render({ reset: true });
});

Hooks.on("regionEvent", async (region) => {
  if (region?.parent && region.name?.toLowerCase().includes("indoor")) {
    await applyOutdoorLighting(region.parent);
  }
});

Hooks.on("updateToken", async (token, changes) => {
  if (changes.sight && token.parent) {
    await applyOutdoorLighting(token.parent);
  }
});

Hooks.on("updateActor", async (actor, changes) => {
  if (changes.system?.attributes?.senses && canvas?.scene) {
    await applyOutdoorLighting(canvas.scene);
  }
});

