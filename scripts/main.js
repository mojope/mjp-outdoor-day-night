const MODULE_ID = "mjp-outdoor-day-night";
const FLAG_OUTDOOR = "isOutdoor";
const FLAG_MOONLIGHT = "hasMoonlight";

let isApplying = false;
let wasPitchBlack = false;

const SCHEDULE = [
  { hour: 0,  darkness: 0.88, color: "#2b436b", moonlightSight: 45 },   // Midnight
  { hour: 5,  darkness: 0.88, color: "#2b436b", moonlightSight: 45 },   // Late Night
  { hour: 6,  darkness: 0.50, color: "#c97a53", moonlightSight: 120 },  // Dawn
  { hour: 8,  darkness: 0.00, color: "#ffffff", moonlightSight: null }, // Full Day (Sun)
  { hour: 17, darkness: 0.05, color: "#ffdfb3", moonlightSight: null }, // Late Afternoon
  { hour: 19, darkness: 0.55, color: "#b85d4b", moonlightSight: 120 },  // Dusk
  { hour: 20, darkness: 0.88, color: "#2b436b", moonlightSight: 45 },   // Night starts
  { hour: 24, darkness: 0.88, color: "#2b436b", moonlightSight: 45 }    // Midnight wrap
];

function hexToRgb(hex) {
  const num = parseInt(hex.replace("#", ""), 16);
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

function getLightingForHour(hour, hasMoonlight) {
  const h = ((hour % 24) + 24) % 24;
  const noMoonlight = !hasMoonlight;

  for (let i = 0; i < SCHEDULE.length - 1; i++) {
    const start = SCHEDULE[i];
    const end = SCHEDULE[i + 1];
    if (h >= start.hour && h <= end.hour) {
      const span = end.hour - start.hour || 1;
      const t = (h - start.hour) / span;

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
  }
  return { darkness: 0, color: "#ffffff", moonlightSight: null, isPitchBlackNight: false };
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

// 1. Add "Outdoor Dynamic Day/Night" checkbox to Scene Edit -> Basics tab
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

// 2. Add Moonlight button to Lighting Controls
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
    button: true,
    active: currentMoonlight,
    visible: Boolean(canvas?.scene?.getFlag(MODULE_ID, FLAG_OUTDOOR)),
    onChange: async () => {
      if (!canvas?.scene) return;
      const nextState = !Boolean(canvas.scene.getFlag(MODULE_ID, FLAG_MOONLIGHT));
      await canvas.scene.setFlag(MODULE_ID, FLAG_MOONLIGHT, nextState);
    }
  };
});

// 3. React to time changes, flag changes, canvas load, Indoor regions, and D&D 5.5e sheet vision updates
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
