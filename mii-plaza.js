// Wii Mii Channel Plaza 3D Mode for kariyamii/MiiCreator
// Controls: left-drag = pan view, right-drag = orbit, wheel = zoom, click a Mii = info card.
// Fixes:
// 1. Calls loadBodyModels() (which loads ALL body model packs: wiiu, wii, switch, miitomo,
//    streetpass — see ffl-resources.js:60 `if (t === !0) await loadBodyModels()`) before spawning
//    Miis! Previously only the default body model was loaded in memory, which is why only a
//    handful of animations appeared!
// 2. Also includes the animated "Pose.XX" clips (where duration > 0.35s) alongside named body
//    animations, while filtering out drop-in, floating, sitting, and floor-clipping clips.
// 2b. NEW: drag a Mii by the head to pick it up (it freaks out while held), drop it anywhere.
//     Reset Camera button (or press R). The plaza floor fades into the sky instead of ending in a rim.
// 2c. NEW: top-right graphics panel: Max Miis, Reflections (off/low/high), Shadows (shadow-map size).
//     Settings are remembered in localStorage ('miiPlazaSettings').
// 2d. NEW: face-mask meshes are skipped when rendering the shadow map (they made shadows look wrong).
//     NEW: "Hide UI (H)" button; press H to hide/show the whole HUD (handy for screenshots).
// 2e. NEW: Settings > Interface (orbit sensitivity, smooth/step zoom, pan + orbit momentum, throw Miis,
//     UI scale, hide the Show UI button). Stepping-in-place clips are filtered out of the idle pool.
// 2f. NEW: Miis blink now and then. Optional 3000-Mii limit (Settings > Graphics, with a warning).
// 2g. NEW: walking for the Wii / Wii U / Switch / StreetPass bodies (see WALK_CLIP_BY_BODY + applyProceduralWalk).
//     WaraWara reflections keep their brightness (and dim a little in shadow); soft shimmer option.
// 2h. NEW: only animation clips that fit the body's skeleton are used (no more T-posed / twisted idles on Wii, Wii U, Switch, StreetPass).
//     NEW: Settings > Graphics > 'Fade reflections with distance' (works with Low and High): the mirror image fades out with height above the floor, like the Wii U plaza.
// 2i. NEW: held poses (Wii "Pose.XX", Wii U / Switch "Wait") count as idles again, with a little procedural
//     movement on top, so the Wii and Switch bodies no longer fall back to the arms-out bind pose.
//     NEW: Settings > Graphics > Blinking (off = no blinking and the blink faces are never loaded / are unloaded).
// 2j. NEW: pants colour check for every body (black / favourite red / special gold / transferred blue), regular standing idle is
//     more common, clips that don't loop smoothly play once and settle into an idle, look-at-viewer + follow-Mii options,
//     max framerate + framerate counter, Names/Sound remembered, fixed-size scrolling settings window, smaller Basic tiles,
//     Shadows > Off (no shadow or blob at all).
// 3. Keeps the 4th-from-the-end walk cycle, shuffle-bag cycling, Dp() head/hat attachment,
//    head rotation clamping, real Mii names, Mii Editor button hiding, and no extra BGM.

(function () {
  if (window.__MII_PLAZA_INITIALIZED__) return;
  window.__MII_PLAZA_INITIALIZED__ = true;
  console.log('[MiiPlaza] build 2026-12-17b (perf pass; held-pose idles for Wii/Switch, blinking option, Interface tab, blinking, optional 3000-Mii limit; pop-up / momentum / hidden Show UI button on by default)');

  const PLAZA_RADIUS = 42.0;
  const DEFAULT_MAX_MIIS = 100;
  const ABS_MAX_MIIS = 500;          // normal limit for Max Miis
  const HIGH_MAX_MIIS = 3000;        // limit when "Raise Mii limit" is on (the Wii U's plaza holds 3000)
  const maxMiisLimit = (g) => (g && g.highLimit ? HIGH_MAX_MIIS : ABS_MAX_MIIS);
  const SETTINGS_KEY = 'miiPlazaSettings';
  const FLOOR_RADIUS = PLAZA_RADIUS + 48.0; // the tiled floor disc is much bigger than the plaza itself

  // ---- Assets (served from /public/assets/miiplaza/) -----------------------------------------
  const ASSET_ROOT = '/assets/miiplaza/';
  const AUDIO_ROOT = ASSET_ROOT + 'plazaaudio/';
  const THEME_ROOT = ASSET_ROOT + 'plazathemes/';

  // Audio
  const WHISTLE_PLAYS = 2;          // the whistle sample is played this many times in a row
  const WHISTLE_GAP = 0.1;          // seconds of silence between plays
  const WHISTLE_VOLUME = 0.7;
  const FOOTSTEP_VOLUME = 0.16;     // quiet on purpose
  const FOOTSTEP_PITCH_MIN = 0.9;   // each step is pitched randomly between these so it never gets grating
  const FOOTSTEP_PITCH_MAX = 1.12;
  const FOOTSTEP_REF_DIST = 2.5;    // full volume inside this distance (camera -> Mii)
  const FOOTSTEP_MAX_DIST = 15.0;   // silent beyond this distance: you only hear Miis up close
  const FOOTSTEP_MAX_PER_FRAME = 6; // safety cap when many Miis step in the same frame

  // Themes. 'basic' is the built-in procedural tiles + grey centre ring. Every other entry is a
  // slot that loads images from its folder. Fields:
  //   floor    - tiling floor image (required)          center   - image for the middle circle (optional)
  //   tileSize - world units per floor repeat (default 1.96, same as Basic)
  //   ring     - true keeps Basic's grey ring on top    sky      - optional background/fog colour, e.g. 0xbfe8ff
  //   mirror   - true tiles the floor with mirrored repeats, so the pattern forms circles around the centre
  //   colorCorrect - { gain:[r,g,b], bias:[r,g,b] } Wii-style (TEV) correction, applied to the floor colour in
  //                  gamma space: out = clamp(tex * gain + bias). Used for textures that ship very dark.
  //   floorAlt - extra file name to try for the floor image if `floor` isn't found
  //   maps     - { normal, specular, emissive } extra images for a lit theme (all optional)
  //   lit      - turns on lighting for the floor (sun + normal/specular/emissive maps); see WaraWara
  //   shimmer  - true shows the "Floor shimmer" setting while this theme is active
  //   All image paths are written with .svg; the Graphics > Theme textures setting swaps the extension to .png
  const DEFAULT_SKY = 0xe1f3ff;
  const PLAZA_THEMES = [
    { id: 'basic', name: 'Basic', builtin: true },
    {
      id: 'miichannel',
      name: 'Mii Channel',
      floor: THEME_ROOT + 'miichannel/floor.svg',
      tileSize: 4.6,   // world units per copy of the image (8 squares across)
      mirror: true,
      colorCorrect: { gain: [1.9, 1.9, 1.9], bias: [0.70, 0.76, 0.82] }
    },
    {
      // Lit theme: uses the albedo, normal, specular and emissive maps (see `lit` below).
      id: 'warawara',
      name: 'WaraWara',
      floor: THEME_ROOT + 'warawara/Floor_Alb.svg',      // albedo (Floor_Alp.* is accepted too, in case it's named that)
      floorAlt: THEME_ROOT + 'warawara/Floor_Alp.svg',
      maps: {
        normal: THEME_ROOT + 'warawara/Floor_Nom.svg',    // two-channel (R,G) normal map; Z is rebuilt in the shader
        specular: THEME_ROOT + 'warawara/Floor_Spm.svg',  // how shiny each part of the floor is
        emissive: THEME_ROOT + 'warawara/Floor_Emm.svg'   // light the floor gives off by itself
      },
      tileSize: 4.6,   // same mapping as Mii Channel: mirrored tiles, 8 squares across
      mirror: true,
      colorCorrect: { gain: [1.08, 1.08, 1.08], bias: [0.08, 0.08, 0.09] },
      lit: {
        ambient: 0.62,        // share of the floor colour that is always lit (rest comes from the sun and is shadowed)
        specular: 0.55,       // brightness of sun glints (x the specular map)
        shininess: 48,        // higher = tighter glints
        normalStrength: 2.0,  // bumpiness of the normal map
        normalFlipY: false,   // set true if the bevels look inverted
        emissive: 0.14,       // how much of the emissive map is added to the floor
        emissiveColor: [0.85, 0.93, 1.0],
        reflDistort: 0.05     // how much the normal map ripples the reflections
      },
      shimmer: true           // enables the optional "Floor shimmer" setting for this theme
    }
  ];

  // Graphics options
  const RES_SCALE_MIN = 25;   // 3D resolution scaler, percent (100 = the normal size: device pixels, capped at 2x)
  const RES_SCALE_MAX = 200;
  const CUSTOM_RES_MIN = 64;  // custom resolution limits, pixels per side
  const CUSTOM_RES_MAX = 8192;
  const SHADOW_RES_OPTIONS = [-1, 0, 512, 1024, 2048, 4096]; // -1 = Off (no shadows or blobs at all), 0 = Blob (just a round blob under each Mii)
  const SHADOW_OPACITY = 0.3;
  const SHADOW_LIGHT_DIR = [-8, 22, -4]; // direction toward the "sun"; shadows fall away from it
  const REFLECTION_STRENGTH = 0.32;      // how visible the floor reflections are (0..1)
  const REFLECTION_TIERS = {
    off: null,
    low: { scale: 0.35, samples: 0, every: 2 },  // quarter-ish res, redrawn every 2nd frame
    high: { scale: 0.6, samples: 4, every: 1 }   // finer, anti-aliased, redrawn every frame
  };
  const COLLIDE_CELL = 1.25;            // collision grid cell size (the push distance is about 0.97)
  const SHADOW_CASTER_MARGIN = 1.1;     // Miis this far outside the view can still throw a shadow into it
  const REFLECTION_FADE_HEIGHT = 1.5;    // world units above the floor at which a faded reflection is gone (a Mii is 1.35 tall)

  // Interface settings
  const ORBIT_SENS_MIN = 25;        // percent (100 = the original orbit speed)
  const ORBIT_SENS_MAX = 300;
  const UI_SCALE_MIN = 50;          // percent (100 = the original UI size)
  const UI_SCALE_MAX = 200;
  const ZOOM_SMOOTH_RATE = 10;      // higher = the smooth zoom settles faster
  const MOMENTUM_FRICTION_PAN = 3.2;   // per second; higher = the glide stops sooner
  const MOMENTUM_FRICTION_ORBIT = 3.0;
  const PAN_MAX_SPEED = 90;         // world units per second, cap on a flick
  const ORBIT_MAX_SPEED = 9;        // radians per second, cap on a flick
  const MOMENTUM_RELEASE_MS = 90;   // the pointer must still be moving this recently when released
  const THROW_MIN_SPEED = 2.5;      // Mii speed (units/s) below which letting go is a plain drop
  const THROW_MAX_SPEED = 24;
  const THROW_LIFT = 0.22;          // upward toss per unit of throw speed
  const THROW_AIR_DRAG = 0.35;      // per second while flying
  const THROW_SLIDE_FRICTION = 3.4; // per second once the Mii slides on the floor
  const THROW_STOP_SPEED = 1.0;     // a sliding Mii stops (and gets up) below this speed

  // Pop-in: how a Mii appears when it loads into the plaza
  const POP_IN_MODES = ['none', 'fade', 'pop'];
  const POP_IN_FADE_TIME = 0.6;   // seconds
  const POP_IN_POP_TIME = 0.65;   // seconds
  const POP_IN_BOUNCE = 2.2;      // overshoot of the Pop up animation (higher = bouncier)

  // Walking on the other body types. Only the Miitomo pack has a "walk" in its clip list (the 4th clip from the end, as before).
  // The Wii pack has one too (Pose.04, a 0.65 s loop with the legs swinging). Wii U, Switch and StreetPass ship
  // no walk clip at all, so they get a procedural one: legs/arms swing from the bones, or a waddle with no legs.
  const FILTER_UNFIT_CLIPS = true;  // drop animation clips that do not fit the body's skeleton (set false to get the old behaviour)
  const WALK_CLIP_BY_BODY = { wii: 'Pose.04' };
  const WALK_PROC_BY_BODY = { wii: 'legs', wiiu: 'legs', switch: 'legs', streetpass: 'waddle', stp: 'waddle' };
  const PROC_LEG_SWING = 0.55;    // radians, thigh swing each way
  const PROC_KNEE_BEND = 0.75;    // radians, shin bend while the leg swings forward
  const PROC_ARM_SWING = 0.42;    // radians
  const PROC_WADDLE = 0.09;       // radians, side-to-side tilt for bodies without legs

  // Blinking: the face mask texture is swapped for the "blink" expression (FFL expression 5) for a moment
  const BLINK_EXPRESSION = 5;
  const BLINK_MIN_GAP = 2.0;      // seconds between blinks (random between these)
  const BLINK_MAX_GAP = 6.0;
  const BLINK_TIME = 0.13;        // how long the eyes stay shut
  const BLINK_DOUBLE_CHANCE = 0.2; // chance of a quick second blink
  // Read by the Mii builder (a plain function, no access to the controller): false = don't even load the blink face
  const plazaRuntime = { blinking: true };

  // Held poses: a clip with no motion of its own (Wii "Pose.XX", Wii U / Switch "Wait") is still a good idle, as long as
  // it is not the T-pose / bind pose. Arms count as "held out" when both stay within this of horizontal
  // (0 = exactly sideways, 1 = straight up or down; 0.45 is about 27 degrees).
  const ARMS_OUT_LEVEL = 0.45;

  // The plain standing idle ("Wait") gets this many slots in the shuffle bag (1 = same as every other idle)
  const IDLE_STAND_WEIGHT = 2;
  // Clicked Miis: look up at the viewer, and the optional follow camera
  const LOOK_UP_MAX = 0.55;        // radians the head may tilt up
  const FOLLOW_ZOOM = 11;          // camera distance when following a Mii
  const FOLLOW_LINGER = 4.0;       // seconds a followed Mii stays put before it wanders off
  const FOLLOW_EASE = 5.0;         // how quickly the view catches up with a followed Mii
  const FPS_CAP_MAX = 240; // max framerate slider: 0 = unlimited, otherwise 1 to this many frames per second
  const BASIC_TILE_SIZE = 1.15;    // world units per repeat of the Basic floor image (2 squares) = same square size as the other themes
  // A clip "loops smoothly" when its last frame matches its first frame; otherwise it plays once and the Mii settles into an idle.
  const LOOP_JUMP_ANGLE = 0.35;    // radians: any bone jumping more than this between the last and first frame
  const LOOP_JUMP_SOFT = 0.15;     // ... or this many bones (LOOP_JUMP_COUNT) jumping more than this
  const LOOP_JUMP_COUNT = 3;
  const LOOP_JUMP_POS = 0.15;      // position / scale: jump bigger than this fraction of the track's own range

  function loadPlazaSettings() {
    const d = {
      maxMiis: DEFAULT_MAX_MIIS, reflections: 'low', shadows: 1024, theme: 'basic',
      shadowFilter: 'linear', resScale: 100, customResOn: false, customW: 1280, customH: 720,
      antialias: true, blinking: true, popIn: 'pop', texFormat: 'svg', shimmer: true, shimmerStyle: 'soft', reflFade: true,
      lookAtViewer: true, followMii: true, maxFps: 0, showFps: false, showNames: true, soundOn: true,
      orbitSens: 100, zoomMode: 'smooth', panMomentum: true, orbitMomentum: true, throwMiis: false,
      uiScale: 100, hideToggleBtn: true, highLimit: false, lodEnabled: true, lodDistance: 100
    };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const o = JSON.parse(raw);
        d.highLimit = o.highLimit === true;
        if (Number.isFinite(o.maxMiis)) d.maxMiis = Math.max(1, Math.min(maxMiisLimit(d), Math.round(o.maxMiis)));
        if (typeof o.reflections === 'string' && Object.prototype.hasOwnProperty.call(REFLECTION_TIERS, o.reflections)) {
          d.reflections = o.reflections;
        }
        if (SHADOW_RES_OPTIONS.includes(o.shadows)) d.shadows = o.shadows;
        if (typeof o.theme === 'string' && PLAZA_THEMES.some((t) => t.id === o.theme)) d.theme = o.theme;
        if (o.shadowFilter === 'linear' || o.shadowFilter === 'point') d.shadowFilter = o.shadowFilter;
        if (Number.isFinite(o.resScale)) d.resScale = Math.max(RES_SCALE_MIN, Math.min(RES_SCALE_MAX, Math.round(o.resScale)));
        d.customResOn = o.customResOn === true;
        if (Number.isFinite(o.customW)) d.customW = Math.max(CUSTOM_RES_MIN, Math.min(CUSTOM_RES_MAX, Math.round(o.customW)));
        if (Number.isFinite(o.customH)) d.customH = Math.max(CUSTOM_RES_MIN, Math.min(CUSTOM_RES_MAX, Math.round(o.customH)));
        if (typeof o.antialias === 'boolean') d.antialias = o.antialias;
        if (POP_IN_MODES.includes(o.popIn)) d.popIn = o.popIn;
        if (typeof o.blinking === 'boolean') d.blinking = o.blinking;
        if (o.texFormat === 'svg' || o.texFormat === 'png') d.texFormat = o.texFormat;
        if (typeof o.shimmer === 'boolean') d.shimmer = o.shimmer;
        if (typeof o.reflFade === 'boolean') d.reflFade = o.reflFade;
        for (const k of ['lookAtViewer', 'followMii', 'showFps', 'showNames', 'soundOn']) if (typeof o[k] === 'boolean') d[k] = o[k];
        if (Number.isFinite(o.maxFps)) d.maxFps = Math.max(0, Math.min(FPS_CAP_MAX, Math.round(o.maxFps)));
        if (o.shimmerStyle === 'soft' || o.shimmerStyle === 'sharp') d.shimmerStyle = o.shimmerStyle;
        else if (o.shimmerStyle === 'tiles') d.shimmerStyle = 'sharp'; // old name
        if (Number.isFinite(o.orbitSens)) d.orbitSens = Math.max(ORBIT_SENS_MIN, Math.min(ORBIT_SENS_MAX, Math.round(o.orbitSens)));
        if (o.zoomMode === 'smooth' || o.zoomMode === 'steps') d.zoomMode = o.zoomMode;
        if (typeof o.panMomentum === 'boolean') d.panMomentum = o.panMomentum;
        if (typeof o.orbitMomentum === 'boolean') d.orbitMomentum = o.orbitMomentum;
        d.throwMiis = o.throwMiis === true;
        if (typeof o.lodEnabled === 'boolean') d.lodEnabled = o.lodEnabled;
        if (Number.isFinite(o.lodDistance)) d.lodDistance = Math.max(50, Math.min(200, Math.round(o.lodDistance)));
        if (Number.isFinite(o.uiScale)) d.uiScale = Math.max(UI_SCALE_MIN, Math.min(UI_SCALE_MAX, Math.round(o.uiScale)));
        if (typeof o.hideToggleBtn === 'boolean') d.hideToggleBtn = o.hideToggleBtn;
      }
    } catch (_) {}
    return d;
  }

  function savePlazaSettings(g) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(g)); } catch (_) {}
  }

  function getMC() {
    return window.__MiiCreatorInternal || {};
  }

  function resolveTHREE() {
    const mc = getMC();
    if (typeof mc.getTHREE === 'function') {
      try {
        const t = mc.getTHREE();
        if (t) return t;
      } catch (_) {}
    }
    return mc.THREE || window.THREE || null;
  }

  function injectStyles() {
    if (document.getElementById('mii-plaza-styles')) return;
    const style = document.createElement('style');
    style.id = 'mii-plaza-styles';
    style.textContent = `
      #mii-plaza-launch-btn {
        position: fixed;
        bottom: 18px;
        right: 18px;
        z-index: 2147483646;
        background: linear-gradient(180deg, #ffffff 0%, #e4eef7 100%);
        color: #1c5d99;
        border: 2.5px solid #6ab8f7;
        border-radius: 999px;
        padding: 10px 20px;
        font-family: system-ui, -apple-system, sans-serif;
        font-weight: 700;
        font-size: 14px;
        cursor: pointer;
        box-shadow: 0 4px 16px rgba(0, 85, 165, 0.32), inset 0 1px 0 #fff;
        display: flex;
        align-items: center;
        gap: 8px;
        transition: transform 0.14s ease, box-shadow 0.14s ease;
      }
      #mii-plaza-launch-btn:hover {
        transform: translateY(-2px);
        box-shadow: 0 6px 20px rgba(0, 115, 220, 0.42), inset 0 1px 0 #fff;
      }
      #mii-plaza-overlay {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        background: #e1f3ff;
        display: none;
        flex-direction: column;
        overflow: hidden;
        user-select: none;
        font-family: system-ui, -apple-system, sans-serif;
      }
      #mii-plaza-overlay.active {
        display: flex;
      }
      #mii-plaza-canvas-host {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
      }
      #mii-plaza-canvas-host canvas {
        display: block;
        width: 100% !important;
        height: 100% !important;
      }
      .wii-hud-top {
        position: relative;
        z-index: 10;
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        padding: 16px 22px;
        pointer-events: none;
      }
      .wii-pill {
        pointer-events: auto;
        background: linear-gradient(180deg, rgba(255,255,255,0.95) 0%, rgba(232,243,252,0.92) 100%);
        border: 2.5px solid #80c6fa;
        border-radius: 999px;
        padding: 7px 18px;
        color: #1f5c99;
        font-weight: 700;
        font-size: 14px;
        box-shadow: 0 4px 12px rgba(0, 65, 130, 0.18), inset 0 2px 0 rgba(255,255,255,0.9);
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .wii-pill-status {
        display: inline-block;
        white-space: nowrap;
        will-change: transform, opacity;
      }
      .wii-pill-status.roll-in {
        animation: wiiPillRollIn 0.32s cubic-bezier(0.2, 0.75, 0.25, 1) both;
      }
      @keyframes wiiPillRollIn {
        from { transform: translateY(115%); opacity: 0; }
        to { transform: translateY(0); opacity: 0.75; }
      }
      .wii-hud-bottom {
        position: absolute;
        bottom: 14px;
        right: 16px;
        left: auto;
        max-width: calc(100% - 32px);
        z-index: 10;
        display: flex;
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 8px;
        pointer-events: none;
      }
      .wii-hud-bottom .wii-action-btn {
        padding: 6px 14px;
        font-size: 12px;
        border-width: 2px;
        box-shadow: 0 3px 8px rgba(0, 70, 140, 0.2), inset 0 2px 0 #ffffff;
      }
      .wii-hud-bottom-left {
        position: absolute;
        bottom: 14px;
        left: 16px;
        z-index: 11;
        display: flex;
        pointer-events: none;
      }
      #mii-plaza-uitoggle-btn {
        padding: 6px 14px;
        font-size: 12px;
        border-width: 2px;
        box-shadow: 0 3px 8px rgba(0, 70, 140, 0.2), inset 0 2px 0 #ffffff;
        transition: transform 0.12s ease, background 0.12s ease, opacity 0.2s ease;
      }
      #mii-plaza-overlay.ui-hidden #mii-plaza-uitoggle-btn {
        opacity: 0.45;
      }
      #mii-plaza-overlay.ui-hidden #mii-plaza-uitoggle-btn:hover {
        opacity: 1;
      }
      #mii-plaza-overlay.ui-hidden .wii-hud-top,
      #mii-plaza-overlay.ui-hidden .wii-hud-bottom,
      #mii-plaza-overlay.ui-hidden .wii-info-card,
      #mii-plaza-overlay.ui-hidden .wii-settings-modal,
      #mii-plaza-overlay.ui-hidden .wii-name-tag {
        visibility: hidden !important;
        pointer-events: none !important;
      }
      .wii-action-btn {
        pointer-events: auto;
        background: linear-gradient(180deg, #ffffff 0%, #dcebf7 100%);
        border: 2.5px solid #6ab8f7;
        border-radius: 999px;
        padding: 10px 22px;
        color: #16558f;
        font-weight: 700;
        font-size: 14px;
        cursor: pointer;
        box-shadow: 0 4px 12px rgba(0, 70, 140, 0.22), inset 0 2px 0 #ffffff;
        transition: transform 0.12s ease, background 0.12s ease;
      }
      .wii-action-btn:hover {
        transform: scale(1.04);
        background: linear-gradient(180deg, #ffffff 0%, #cbe4f8 100%);
      }
      .wii-action-btn:active {
        transform: scale(0.97);
      }
      .wii-name-tag {
        position: absolute;
        left: 0;
        top: 0;
        z-index: 8;
        will-change: transform;
        background: rgba(255, 255, 255, 0.92);
        border: 2px solid #6ab8f7;
        border-radius: 999px;
        padding: calc(2px * var(--plaza-ui-scale, 1)) calc(10px * var(--plaza-ui-scale, 1));
        font-size: calc(12px * var(--plaza-ui-scale, 1));
        font-weight: 700;
        color: #164e87;
        white-space: nowrap;
        pointer-events: none;
        box-shadow: 0 2px 6px rgba(0,0,0,0.15);
      }
      #mii-plaza-canvas-host canvas { cursor: grab; }
      .wii-info-card {
        position: absolute;
        z-index: 12;
        left: 28px;
        top: 50%;
        transform: translateY(-50%);
        width: 270px;
        background: linear-gradient(180deg, #ffffff 0%, #eef6fc 100%);
        border: 3px solid #80c6fa;
        border-radius: 22px;
        padding: 16px 18px 14px;
        color: #1f5c99;
        box-shadow: 0 8px 26px rgba(0, 0, 0, 0.22), inset 0 2px 0 #fff;
        display: none;
      }
      .wii-info-card.active { display: block; }
      .wii-info-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 10px;
        padding-bottom: 8px;
        padding-right: 26px;
        border-bottom: 2px dashed #bfe0f8;
      }
      .wii-info-name {
        font-size: 20px;
        font-weight: 800;
        color: #164e87;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      #mii-plaza-overlay .wii-info-close {
        all: unset;
        box-sizing: border-box;
        position: absolute;
        top: 8px;
        right: 8px;
        width: 18px;
        height: 18px;
        background: #fff;
        border: 1.5px solid #6ab8f7;
        border-radius: 4px;
        cursor: pointer;
        display: block;
      }
      #mii-plaza-overlay .wii-info-close::before,
      #mii-plaza-overlay .wii-info-close::after {
        content: '';
        position: absolute;
        left: 50%;
        top: 50%;
        width: 11px;
        height: 2px;
        background: #16558f;
        border-radius: 1px;
      }
      #mii-plaza-overlay .wii-info-close::before { transform: translate(-50%, -50%) rotate(45deg); }
      #mii-plaza-overlay .wii-info-close::after { transform: translate(-50%, -50%) rotate(-45deg); }
      #mii-plaza-overlay .wii-info-close:hover { background: #e4f2fd; }
      #mii-plaza-overlay .wii-info-close:focus-visible { outline: 2px solid #16558f; outline-offset: 1px; }
      .wii-info-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 5px 0;
        font-size: 14px;
      }
      .wii-info-label { font-weight: 700; color: #5b8fbd; }
      .wii-info-value { font-weight: 700; color: #164e87; display: flex; align-items: center; gap: 6px; }
      .wii-info-swatch {
        width: 14px; height: 14px; border-radius: 50%;
        border: 2px solid rgba(0,0,0,0.25); display: inline-block;
      }
      #mii-plaza-overlay .wii-hud-right {
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 8px;
      }
      #mii-plaza-overlay .wii-gfx {
        flex-wrap: wrap;
        justify-content: flex-end;
        gap: 8px 16px;
        padding: 6px 16px;
        font-size: 12px;
      }
      #mii-plaza-overlay .wii-gfx label {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0;
        font-weight: 700;
        color: #1f5c99;
      }
      #mii-plaza-overlay .wii-gfx input,
      #mii-plaza-overlay .wii-gfx select {
        box-sizing: border-box;
        height: 24px;
        margin: 0;
        padding: 2px 6px;
        font: inherit;
        font-size: 12px;
        font-weight: 700;
        color: #164e87;
        background: #fff;
        border: 2px solid #6ab8f7;
        border-radius: 8px;
        user-select: text;
        -webkit-user-select: text;
      }
      #mii-plaza-overlay .wii-gfx input { width: 58px; }
      #mii-plaza-overlay .wii-gfx input:focus,
      #mii-plaza-overlay .wii-gfx select:focus { outline: 2px solid #16558f; outline-offset: 1px; }

      /* ---- Interface settings: UI scale, fully hidden Show UI button, toast ---- */
      #mii-plaza-overlay .wii-hud-top,
      #mii-plaza-overlay .wii-hud-bottom,
      #mii-plaza-overlay .wii-hud-bottom-left,
      #mii-plaza-overlay .wii-info-card,
      #mii-plaza-overlay .wii-settings-card,
      #mii-plaza-overlay .wii-toast {
        zoom: var(--plaza-ui-scale, 1);
      }
      #mii-plaza-overlay.ui-hidden.ui-btn-gone .wii-hud-bottom-left {
        visibility: hidden !important;
        pointer-events: none !important;
      }
      #mii-plaza-overlay .wii-toast {
        position: absolute;
        left: 50%;
        bottom: 22px;
        z-index: 13;
        padding: 6px 16px;
        font: 700 12px system-ui, -apple-system, sans-serif;
        color: #fff;
        white-space: nowrap;
        background: rgba(22, 78, 135, 0.88);
        border-radius: 999px;
        opacity: 0;
        transform: translateX(-50%) translateY(6px);
        pointer-events: none;
        transition: opacity 0.25s ease, transform 0.25s ease;
      }
      #mii-plaza-overlay .wii-toast.show {
        opacity: 1;
        transform: translateX(-50%) translateY(0);
      }

      /* ---- Settings popup ---- */
      .wii-settings-modal {
        position: absolute;
        inset: 0;
        z-index: 20;
        display: none;
        align-items: center;
        justify-content: center;
        background: rgba(20, 60, 100, 0.28);
      }
      .wii-settings-modal.active { display: flex; }
      .wii-settings-card {
        position: relative;
        box-sizing: border-box;
        width: min(430px, calc(100% - 32px));
        height: min(560px, calc(100% - 32px));
        display: flex;
        flex-direction: column;
        overflow: hidden;
        background: linear-gradient(180deg, #ffffff 0%, #eef6fc 100%);
        border: 3px solid #80c6fa;
        border-radius: 22px;
        padding: 16px 18px 18px;
        color: #1f5c99;
        box-shadow: 0 10px 34px rgba(0, 0, 0, 0.28), inset 0 2px 0 #fff;
      }
      .wii-settings-head {
        font-size: 20px;
        font-weight: 800;
        color: #164e87;
        padding: 0 30px 8px 0;
        margin-bottom: 10px;
        border-bottom: 2px dashed #bfe0f8;
      }
      .wii-tabs { display: flex; gap: 6px; margin-bottom: 12px; }
      .wii-tab {
        flex: 1;
        padding: 6px 10px;
        font: inherit;
        font-size: 13px;
        font-weight: 800;
        color: #16558f;
        background: #fff;
        border: 2px solid #6ab8f7;
        border-radius: 999px;
        cursor: pointer;
      }
      .wii-tab:hover { background: #e4f2fd; }
      #mii-plaza-overlay .wii-tab.active {
        background: #cfe8fc !important;
        color: #0f4c81 !important;
        border-color: #2f8fe0 !important;
        text-shadow: none !important;
      }
      .wii-limit-warn { margin: -2px 0 6px; padding: 6px 10px; font-size: 12px; font-weight: 700; color: #92400e; background: #fff4d6; border: 2px solid #f5c36b; border-radius: 10px; }
      .wii-limit-warn.hidden { display: none; }
      .wii-tab-panel { display: none; }
      .wii-tab-panel.active { display: block; flex: 1 1 auto; min-height: 0; overflow-y: auto; margin-right: -10px; padding-right: 10px; scrollbar-width: thin; scrollbar-color: #6ab8f7 #e4f2fd; }
      .wii-tab-panel.active::-webkit-scrollbar { width: 8px; }
      .wii-tab-panel.active::-webkit-scrollbar-track { background: #e4f2fd; border-radius: 8px; }
      .wii-tab-panel.active::-webkit-scrollbar-thumb { background: #6ab8f7; border-radius: 8px; }
      .wii-settings-head, .wii-tabs { flex: none; }
      #mii-plaza-overlay .wii-fps { position: absolute; left: 50%; top: 10px; transform: translateX(-50%); z-index: 14; padding: 2px 10px; font: 700 12px system-ui, -apple-system, sans-serif; color: #164e87; background: rgba(255,255,255,0.85); border: 2px solid #6ab8f7; border-radius: 999px; pointer-events: none; }
      .wii-setting-row {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 12px;
        padding: 7px 0;
        font-size: 14px;
        font-weight: 700;
      }
      .wii-setting-row select {
        box-sizing: border-box;
        height: 26px;
        padding: 2px 8px;
        font: inherit;
        font-size: 13px;
        font-weight: 700;
        color: #164e87;
        background: #fff;
        border: 2px solid #6ab8f7;
        border-radius: 8px;
      }
      .wii-setting-row select:focus { outline: 2px solid #16558f; outline-offset: 1px; }
      .wii-res-scale { display: flex; align-items: center; gap: 8px; }
      .wii-res-scale input[type=range] { width: 150px; accent-color: #2f8fe0; }
      .wii-res-scale output { min-width: 40px; text-align: right; font-size: 13px; font-weight: 800; color: #164e87; }
      .wii-check { display: flex; align-items: center; gap: 6px; cursor: pointer; }
      .wii-check input { width: 16px; height: 16px; accent-color: #2f8fe0; cursor: pointer; }
      .wii-res-inputs { display: flex; align-items: center; gap: 6px; }
      .wii-res-inputs input[type=text] {
        box-sizing: border-box;
        width: 62px;
        height: 26px;
        padding: 2px 6px;
        font: inherit;
        font-size: 13px;
        font-weight: 700;
        text-align: center;
        color: #164e87;
        background: #fff;
        border: 2px solid #6ab8f7;
        border-radius: 8px;
        user-select: text;
        -webkit-user-select: text;
      }
      .wii-res-inputs input[type=text]:focus { outline: 2px solid #16558f; outline-offset: 1px; }
      .wii-res-inputs input[type=text]:disabled { opacity: 0.45; }
      .wii-res-scale.disabled { opacity: 0.45; pointer-events: none; }
      .wii-fps-slider input[type=range] { width: 170px; }
      .wii-fps-slider output { min-width: 68px; }
      .wii-theme-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
      .wii-theme-card {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        padding: 8px 6px;
        font: inherit;
        color: #16558f;
        background: #fff;
        border: 2.5px solid #bfe0f8;
        border-radius: 14px;
        cursor: pointer;
      }
      .wii-theme-card:hover { background: #e4f2fd; }
      .wii-theme-card.active { border-color: #2f8fe0; background: #e4f2fd; box-shadow: 0 0 0 2px #bfe0f8; }
      .wii-theme-card.empty .wii-theme-swatch { opacity: 0.45; }
      .wii-theme-swatch {
        width: 100%;
        height: 54px;
        border-radius: 10px;
        border: 2px solid #d3e6f5;
        background-color: #ececec;
        background-size: cover;
        background-position: center;
      }
      .wii-theme-swatch.basic {
        background-color: #ffffff;
        background-image:
          linear-gradient(45deg, #ececec 25%, transparent 25%, transparent 75%, #ececec 75%),
          linear-gradient(45deg, #ececec 25%, transparent 25%, transparent 75%, #ececec 75%);
        background-size: 14px 14px;
        background-position: 0 0, 7px 7px;
      }
      .wii-theme-name { font-size: 13px; font-weight: 800; }
      .wii-theme-sub { font-size: 11px; font-weight: 700; color: #7a9fc2; min-height: 13px; }
      .wii-setting-row.hidden { display: none; }
      .wii-theme-msg { margin-top: 10px; min-height: 16px; font-size: 12px; font-weight: 700; color: #b45309; }
    `;
    document.head.appendChild(style);
  }

  class PlazaSfx {
    constructor() {
      this.ctx = null;
      this.master = null;
      this.muted = false;
      this.whistleBuffer = null;
      this.footstepBuffer = null;
      this._loads = {};
    }

    // Must first be called from a click (browsers only allow audio after a user gesture).
    ensure() {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!this.ctx) {
        this.ctx = new AudioCtx();
        this.master = this.ctx.createGain();
        this.master.gain.value = 1;
        this.master.connect(this.ctx.destination);
      }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      this.preload('whistle', AUDIO_ROOT + 'whistle.wav');
      this.preload('footstep', AUDIO_ROOT + 'footstep.wav');
      return this.ctx;
    }

    preload(name, url) {
      if (this._loads[name]) return this._loads[name];
      this._loads[name] = fetch(url)
        .then((r) => {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.arrayBuffer();
        })
        .then((ab) => this.ctx.decodeAudioData(ab))
        .then((buf) => {
          this[name + 'Buffer'] = buf;
          return buf;
        })
        .catch((e) => {
          console.warn(`[MiiPlaza] Could not load ${url}:`, e);
          this[name + 'Buffer'] = null;
          return null;
        });
      return this._loads[name];
    }

    // whistle.wav, played WHISTLE_PLAYS times back to back (old synth whistle if the file is missing)
    async playWhistle() {
      if (this.muted || !this.ensure()) return;
      const buf = await this._loads.whistle;
      if (this.muted || !this.ctx) return;
      if (!buf) {
        this.playSynthWhistle();
        return;
      }
      let t = this.ctx.currentTime + 0.02;
      for (let i = 0; i < WHISTLE_PLAYS; i++) {
        const src = this.ctx.createBufferSource();
        src.buffer = buf;
        const gain = this.ctx.createGain();
        gain.gain.value = WHISTLE_VOLUME;
        src.connect(gain);
        gain.connect(this.master);
        src.start(t);
        t += buf.duration + WHISTLE_GAP;
      }
    }

    playSynthWhistle() {
      const now = this.ctx.currentTime;
      const notes = [880, 1174.66, 1318.51];
      notes.forEach((freq, idx) => {
        const osc = this.ctx.createOscillator();
        const gain = this.ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.11);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.03, now + idx * 0.11 + 0.09);
        gain.gain.setValueAtTime(0.001, now + idx * 0.11);
        gain.gain.linearRampToValueAtTime(0.08, now + idx * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.11 + 0.14);
        osc.connect(gain);
        gain.connect(this.master);
        osc.start(now + idx * 0.11);
        osc.stop(now + idx * 0.11 + 0.15);
      });
    }

    // Where the "ears" are (the camera), so steps pan left/right and fade with distance.
    setListener(px, py, pz, fx, fy, fz, ux, uy, uz) {
      if (!this.ctx) return;
      const L = this.ctx.listener;
      if (L.positionX) {
        L.positionX.value = px; L.positionY.value = py; L.positionZ.value = pz;
        L.forwardX.value = fx; L.forwardY.value = fy; L.forwardZ.value = fz;
        L.upX.value = ux; L.upY.value = uy; L.upZ.value = uz;
      } else if (L.setPosition) {
        L.setPosition(px, py, pz);
        L.setOrientation(fx, fy, fz, ux, uy, uz);
      }
    }

    // One footstep at a world position. Random pitch + volume keep repeated steps from sounding robotic.
    playFootstep(x, y, z) {
      const ctx = this.ctx;
      const buf = this.footstepBuffer;
      if (!ctx || !buf || this.muted) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = FOOTSTEP_PITCH_MIN + Math.random() * (FOOTSTEP_PITCH_MAX - FOOTSTEP_PITCH_MIN);
      const gain = ctx.createGain();
      gain.gain.value = FOOTSTEP_VOLUME * (0.8 + Math.random() * 0.4);
      const pan = ctx.createPanner();
      pan.panningModel = 'equalpower';
      pan.distanceModel = 'linear';
      pan.refDistance = FOOTSTEP_REF_DIST;
      pan.maxDistance = FOOTSTEP_MAX_DIST;
      pan.rolloffFactor = 1;
      if (pan.positionX) {
        pan.positionX.value = x; pan.positionY.value = y; pan.positionZ.value = z;
      } else if (pan.setPosition) {
        pan.setPosition(x, y, z);
      }
      src.connect(gain);
      gain.connect(pan);
      pan.connect(this.master);
      src.start();
    }
  }

  // Extra GLSL for the floor: lighting uniforms + a copy of the shadow-map lookup, so a lit floor can
  // take shadows into its own lighting instead of being darkened by the overlay afterwards.
  const FLOOR_LIT_DECLS = `
uniform float uLit;
uniform sampler2D tNormal;
uniform sampler2D tSpec;
uniform sampler2D tEmm;
uniform float uHasNormal;
uniform float uHasSpec;
uniform float uHasEmm;
uniform vec3 uLightDir;
uniform float uAmbient;
uniform float uSpecStrength;
uniform float uShininess;
uniform float uNormalStrength;
uniform float uNormalFlipY;
uniform float uEmmStrength;
uniform vec3 uEmmColor;
uniform float uReflDistort;
uniform float uShimmer;
uniform float uShimmerStrength;
uniform float uShimmerSoft;
uniform float uTime;
uniform float uShadowOn;
uniform sampler2D tShadow;
uniform mat4 uLightVP;
uniform float uTexel;
uniform float uDepthRange;
uniform float uBias;
uniform float uLinear;

float pzHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// smooth value noise (used by the soft shimmer: no square cell edges)
float pzNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(pzHash(i), pzHash(i + vec2(1.0, 0.0)), f.x), mix(pzHash(i + vec2(0.0, 1.0)), pzHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// twinkle of one floor square (same for both styles); Soft blends neighbouring squares smoothly
float pzTw(vec2 c, float e) { return pow(0.5 + 0.5 * sin(uTime * 1.7 + pzHash(c) * 6.2831), e); }
float pzUnpackDepth(vec4 v) {
  return dot(v, vec4(0.99609375, 0.99609375 / 256.0, 0.99609375 / 65536.0, 1.0 / 16777216.0));
}
float pzCmp(vec2 uv, float recv) {
  return ((recv - pzUnpackDepth(texture2D(tShadow, uv))) * uDepthRange > uBias) ? 1.0 : 0.0;
}
float pzLinear(vec2 uv, float recv) {
  vec2 t = uv / uTexel - 0.5;
  vec2 f = fract(t);
  vec2 b = (floor(t) + 0.5) * uTexel;
  float s00 = pzCmp(b, recv);
  float s10 = pzCmp(b + vec2(uTexel, 0.0), recv);
  float s01 = pzCmp(b + vec2(0.0, uTexel), recv);
  float s11 = pzCmp(b + vec2(uTexel, uTexel), recv);
  return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
}
// 0..1 shadow at a world position (same maths as the shadow overlay)
float pzShadow(vec3 world) {
  vec4 lc = uLightVP * vec4(world, 1.0);
  vec3 ndc = lc.xyz / lc.w;
  vec2 uv = ndc.xy * 0.5 + 0.5;
  float recv = ndc.z * 0.5 + 0.5;
  float edge = max(abs(ndc.x), abs(ndc.y));
  float inBox = 1.0 - smoothstep(0.82, 1.0, edge);
  float rim = 1.0 - smoothstep(${(PLAZA_RADIUS - 4.0).toFixed(1)}, ${(PLAZA_RADIUS + 2.0).toFixed(1)}, length(world.xz));
  float shadow = 0.0;
  // outside the shadow box / rim the result is multiplied by 0 anyway: don't sample at all
  if (inBox * rim > 0.0) {
    // quick test: if the centre and 8 points around the filter footprint all agree, so does everything between them
    float q = pzCmp(uv, recv)
      + pzCmp(uv + vec2(-2.0, -2.0) * uTexel, recv) + pzCmp(uv + vec2(0.0, -2.0) * uTexel, recv) + pzCmp(uv + vec2(2.0, -2.0) * uTexel, recv)
      + pzCmp(uv + vec2(-2.0, 0.0) * uTexel, recv) + pzCmp(uv + vec2(2.0, 0.0) * uTexel, recv)
      + pzCmp(uv + vec2(-2.0, 2.0) * uTexel, recv) + pzCmp(uv + vec2(0.0, 2.0) * uTexel, recv) + pzCmp(uv + vec2(2.0, 2.0) * uTexel, recv);
    if (q < 0.5) {
      shadow = 0.0;
    } else if (q > 8.5) {
      shadow = 1.0;
    } else if (uLinear > 0.5) {
      for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
          shadow += pzLinear(uv + vec2(float(x), float(y)) * uTexel, recv);
        }
      }
      shadow /= 9.0;
    } else {
      for (int x = -2; x <= 2; x++) {
        for (int y = -2; y <= 2; y++) {
          shadow += pzCmp(uv + vec2(float(x), float(y)) * uTexel, recv);
        }
      }
      shadow /= 25.0;
    }
  }
  return shadow * inBox * rim;
}
`;

  // Runs right after the albedo is sampled. The floor mesh lies in local XY (rotated -90 deg about X),
  // so local +X = world +X, local +Y = world -Z and the surface normal is world +Y.
  const FLOOR_LIT_MAIN = `
// Wii-style colour correction: TEV scale + bias on gamma-space values, clamped
if (uFloorCC > 0.5) {
  vec3 ccG = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(1.0 / 2.2));
  ccG = clamp(ccG * uFloorGain + uFloorBias, 0.0, 1.0);
  diffuseColor.rgb = pow(ccG, vec3(2.2));
}
float plazaFade = smoothstep(uFadeRange.x, uFadeRange.y, length(vPlazaXY));
vec2 reflUv = vReflUv.xy / max(vReflUv.w, 0.0001);

vec3 pzWorld = vec3(vPlazaXY.x, 0.0, -vPlazaXY.y);
vec3 pzN = vec3(0.0, 1.0, 0.0);
vec2 pzNxy = vec2(0.0);
float pzSpec = 1.0;
if (uLit > 0.5) {
  if (uHasNormal > 0.5) {
    // mirrored tiles run the image backwards, so the bump direction flips with them
    vec2 par = mod(floor(vMapUv), 2.0);
    vec2 nxy = (texture2D(tNormal, vMapUv).rg * 2.0 - 1.0) * uNormalStrength;
    nxy.y *= uNormalFlipY;
    nxy *= 1.0 - 2.0 * par;
    float nl = length(nxy);
    if (nl > 0.95) nxy *= 0.95 / nl;
    pzNxy = nxy;
    pzN = normalize(vec3(nxy.x, sqrt(max(0.0, 1.0 - dot(nxy, nxy))), -nxy.y));
  }
  if (uHasSpec > 0.5) pzSpec = texture2D(tSpec, vMapUv).r;
}

// Reflection: rippled by the normal map and scaled by the specular map on lit floors
vec2 pzRefl = reflUv + pzNxy * uReflDistort;
vec4 refl = texture2D(tReflect, pzRefl);
if (uReflStrength <= 0.0 || vReflUv.w <= 0.0 || pzRefl.x < 0.0 || pzRefl.x > 1.0 || pzRefl.y < 0.0 || pzRefl.y > 1.0) refl = vec4(0.0);
float rfk = 1.0;
float rfBoost = 1.0;
if (uReflFade > 0.5 && refl.a > 0.0) {
  // height of the reflected object above the floor, rebuilt from the reflection pass's depth
  float rd = texture2D(tReflDepth, pzRefl).r;
  vec4 rw = uReflInvVP * vec4(pzRefl * 2.0 - 1.0, rd * 2.0 - 1.0, 1.0);
  float rh = max(rw.y / rw.w, 0.0);
  float rf = 1.0 - smoothstep(0.0, uReflFadeH, rh);
  rfk = pow(rf, 1.6);       // fades quickly with height...
  refl.a *= rfk;
  rfBoost = 1.0 + 0.9 * rfk; // ...and is stronger right under the feet
}
float reflAmt = min(refl.a * uReflStrength * rfBoost, 0.75) * (1.0 - plazaFade);
if (uLit > 0.5) reflAmt *= mix(0.35, 1.0, pzSpec);

if (uLit > 0.5) {
  float sh = (uShadowOn > 0.5) ? pzShadow(pzWorld) : 0.0;
  float direct = 1.0 - sh;                      // sun light that reaches this spot
  vec3 Ld = normalize(uLightDir);               // SHADOW_LIGHT_DIR, the same direction the shadow camera uses
  vec3 Vd = normalize(cameraPosition - pzWorld);
  vec3 Hd = normalize(Ld + Vd);
  // flat floor = exactly the albedo; bumps brighten/darken it; shadow removes the sun part
  float diffTerm = max(dot(pzN, Ld), 0.0) / max(Ld.y, 0.0001);
  vec3 lit = diffuseColor.rgb * (uAmbient + (1.0 - uAmbient) * diffTerm * direct);
  // reflections are added on top of the lit floor so reflected Miis keep their own brightness;
  // the mirror is a little weaker inside shadow (less sun on the glossy surface)
  vec3 col = mix(lit, refl.rgb, reflAmt * (1.0 - 0.35 * sh));
  float sp = pow(max(dot(pzN, Hd), 0.0), uShininess) * pzSpec * uSpecStrength;

  float shim = 0.0;
  if (uShimmer > 0.5) {
    vec2 p = pzWorld.xz;
    float sweep;
    float tw;
    float gloss = pzSpec;
    float strengthMul = 1.0;
    if (uShimmerSoft > 0.5) {
      // Soft: the same square-by-square sparkle, but each square blends smoothly into its neighbours,
      // with wider, feathered light sweeps. Same strength as Sharp (strengthMul).
      float s1 = smoothstep(0.40, 1.0, sin(dot(p, vec2(0.62, 0.31)) * 0.32 - uTime * 0.55) * 0.5 + 0.5);
      float s2 = smoothstep(0.50, 1.0, sin(dot(p, vec2(-0.35, 0.70)) * 0.45 + uTime * 0.40 + 1.7) * 0.5 + 0.5);
      sweep = s1 * 0.9 + s2 * 0.7;
      vec2 g = vMapUv * 8.0;
      vec2 gi = floor(g);
      vec2 gf = fract(g);
      gf = gf * gf * (3.0 - 2.0 * gf);
      tw = mix(mix(pzTw(gi, 4.0), pzTw(gi + vec2(1.0, 0.0), 4.0), gf.x),
               mix(pzTw(gi + vec2(0.0, 1.0), 4.0), pzTw(gi + vec2(1.0, 1.0), 4.0), gf.x), gf.y);
      if (uHasSpec > 0.5) gloss = texture2D(tSpec, vMapUv, 3.0).r;
      strengthMul = 1.0;
    } else {
      // Sharp: harder sweeps + a hard per-square twinkle
      float s1 = smoothstep(0.55, 1.0, sin(dot(p, vec2(0.62, 0.31)) * 0.32 - uTime * 0.55) * 0.5 + 0.5);
      float s2 = smoothstep(0.65, 1.0, sin(dot(p, vec2(-0.35, 0.70)) * 0.45 + uTime * 0.40 + 1.7) * 0.5 + 0.5);
      sweep = s1 * 0.8 + s2 * 0.6;
      tw = pzTw(floor(vMapUv * 8.0), 8.0);
    }
    sp *= 1.0 + sweep * 1.5;
    shim = (sweep * (0.25 + 0.75 * gloss) + tw * sweep * gloss) * uShimmerStrength * strengthMul;
  }
  col += vec3(1.0, 0.98, 0.95) * sp * direct;
  col += vec3(0.80, 0.92, 1.0) * shim * direct;
  if (uHasEmm > 0.5) col += uEmmColor * texture2D(tEmm, vMapUv).r * uEmmStrength;
  diffuseColor.rgb = col;
} else {
  diffuseColor.rgb = mix(diffuseColor.rgb, refl.rgb, reflAmt);
}
diffuseColor.rgb = mix(diffuseColor.rgb, uFadeColor, plazaFade);
`;

  function createWiiPlazaEnvironment(THREE) {
    const group = new THREE.Group();
    group.name = 'WiiMiiPlazaEnvironment';

    const tileCanvas = document.createElement('canvas');
    tileCanvas.width = 512;
    tileCanvas.height = 512;
    const tctx = tileCanvas.getContext('2d');

    tctx.fillStyle = '#ffffff';
    tctx.fillRect(0, 0, 512, 512);
    tctx.fillStyle = '#ececec';
    tctx.fillRect(0, 0, 256, 256);
    tctx.fillRect(256, 256, 256, 256);

    tctx.strokeStyle = '#d6d6d6';
    tctx.lineWidth = 4;
    tctx.strokeRect(2, 2, 252, 252);
    tctx.strokeRect(258, 2, 252, 252);
    tctx.strokeRect(2, 258, 252, 252);
    tctx.strokeRect(258, 258, 252, 252);

    tctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
    tctx.lineWidth = 2;
    tctx.strokeRect(6, 6, 244, 244);
    tctx.strokeRect(262, 6, 244, 244);
    tctx.strokeRect(6, 262, 244, 244);
    tctx.strokeRect(262, 262, 244, 244);

    const tileTex = new THREE.CanvasTexture(tileCanvas);
    tileTex.wrapS = THREE.RepeatWrapping;
    tileTex.wrapT = THREE.RepeatWrapping;
    // One big tiled disc that fades into the sky colour, so the plaza seems to go on forever.
    // Square size matches the other themes (BASIC_TILE_SIZE world units per texture repeat of 2x2 squares).
    const FLOOR_R = FLOOR_RADIUS;
    tileTex.repeat.set((FLOOR_R * 2) / BASIC_TILE_SIZE, (FLOOR_R * 2) / BASIC_TILE_SIZE);
    tileTex.anisotropy = 8; // clamped to the GPU's maximum by three.js
    if (THREE.SRGBColorSpace) tileTex.colorSpace = THREE.SRGBColorSpace;

    const floorGeo = new THREE.CircleGeometry(FLOOR_R, 128);
    const floorMat = new THREE.MeshBasicMaterial({ map: tileTex });
    const fadeColor = new THREE.Color(0xe1f3ff); // same as scene.background and fog
    let dummyRefl = null;
    try {
      dummyRefl = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
      dummyRefl.needsUpdate = true;
    } catch (_) {}
    // Shared uniform objects: the controller swaps the reflection texture / strength at runtime
    const floorUniforms = {
      uFadeColor: { value: fadeColor },
      uFadeRange: { value: new THREE.Vector2(PLAZA_RADIUS - 2.0, PLAZA_RADIUS + 40.0) },
      tReflect: { value: dummyRefl },
      uReflMatrix: { value: new THREE.Matrix4() },
      uReflStrength: { value: 0 },
      tReflDepth: { value: dummyRefl },
      uReflInvVP: { value: new THREE.Matrix4() },
      uReflFade: { value: 0 },
      uReflFadeH: { value: REFLECTION_FADE_HEIGHT },
      uFloorCC: { value: 0 },                          // 1 = apply the Wii-style correction below
      uFloorGain: { value: new THREE.Vector3(1, 1, 1) },
      uFloorBias: { value: new THREE.Vector3(0, 0, 0) },
      // ---- lit floor (WaraWara): sun lighting + normal / specular / emissive maps ----
      uLit: { value: 0 },
      tNormal: { value: dummyRefl },
      tSpec: { value: dummyRefl },
      tEmm: { value: dummyRefl },
      uHasNormal: { value: 0 },
      uHasSpec: { value: 0 },
      uHasEmm: { value: 0 },
      uLightDir: { value: new THREE.Vector3(SHADOW_LIGHT_DIR[0], SHADOW_LIGHT_DIR[1], SHADOW_LIGHT_DIR[2]).normalize() },
      uAmbient: { value: 0.62 },
      uSpecStrength: { value: 0.55 },
      uShininess: { value: 48 },
      uNormalStrength: { value: 2.0 },
      uNormalFlipY: { value: 1 },
      uEmmStrength: { value: 0.14 },
      uEmmColor: { value: new THREE.Vector3(0.85, 0.93, 1.0) },
      uReflDistort: { value: 0.05 },
      uShimmer: { value: 0 },
      uShimmerStrength: { value: 0.14 },
      uShimmerSoft: { value: 1 },
      uTime: { value: 0 },
      uShadowOn: { value: 0 },
      // shadow-map inputs: replaced below by the overlay's own uniform objects so both stay in sync
      tShadow: { value: null },
      uLightVP: { value: new THREE.Matrix4() },
      uTexel: { value: 1 / 1024 },
      uDepthRange: { value: 89.0 },
      uBias: { value: 0.04 },
      uLinear: { value: 1 }
    };
    floorMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, floorUniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vPlazaXY;\nvarying vec4 vReflUv;\nuniform mat4 uReflMatrix;'
        )
        .replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\nvPlazaXY = transformed.xy;\nvReflUv = uReflMatrix * vec4(transformed, 1.0);'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          '#include <common>\nvarying vec2 vPlazaXY;\nvarying vec4 vReflUv;\nuniform vec3 uFadeColor;\nuniform vec2 uFadeRange;\nuniform sampler2D tReflect;\nuniform float uReflStrength;\nuniform sampler2D tReflDepth;\nuniform mat4 uReflInvVP;\nuniform float uReflFade;\nuniform float uReflFadeH;\nuniform float uFloorCC;\nuniform vec3 uFloorGain;\nuniform vec3 uFloorBias;\n' + FLOOR_LIT_DECLS
        )
        .replace(
          '#include <map_fragment>',
          '#include <map_fragment>\n' + FLOOR_LIT_MAIN
        );
    };
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    group.add(floor);

    // Real (shadow-map) shadows are drawn onto this transparent overlay, because the floor
    // itself is unlit. The depth texture is filled by MiiPlazaController.renderShadowMap().
    let shadowOverlay = null;
    let shadowUniforms = null;
    try {
      shadowUniforms = {
        tShadow: { value: null },
        uLightVP: { value: new THREE.Matrix4() },
        uShadowOpacity: { value: SHADOW_OPACITY },
        uTexel: { value: 1 / 1024 },
        uDepthRange: { value: 89.0 },
        uBias: { value: 0.04 },
        uLinear: { value: 1 } // 1 = linear (bilinear PCF), 0 = point
      };
      const f1 = (n) => n.toFixed(1);
      const shadowMat = new THREE.ShaderMaterial({
        uniforms: shadowUniforms,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -2,
        vertexShader: `
          varying vec3 vWorld;
          varying vec2 vXY;
          void main() {
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorld = wp.xyz;
            vXY = position.xy;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: `
          #include <packing>
          uniform sampler2D tShadow;
          uniform mat4 uLightVP;
          uniform float uShadowOpacity;
          uniform float uTexel;
          uniform float uDepthRange;
          uniform float uBias;
          uniform float uLinear;
          varying vec3 vWorld;
          varying vec2 vXY;
          // 1 when the receiver is behind the stored occluder depth at this exact texel
          float shadowCmp(vec2 uv, float recv) {
            float d = unpackRGBAToDepth(texture2D(tShadow, uv));
            return ((recv - d) * uDepthRange > uBias) ? 1.0 : 0.0;
          }
          // Linear filtering: bilinearly blend the four neighbouring texels' *comparison results*.
          // (Blending the packed depth values themselves would give garbage at silhouette edges.)
          float shadowLinear(vec2 uv, float recv) {
            vec2 t = uv / uTexel - 0.5;
            vec2 f = fract(t);
            vec2 b = (floor(t) + 0.5) * uTexel;
            float s00 = shadowCmp(b, recv);
            float s10 = shadowCmp(b + vec2(uTexel, 0.0), recv);
            float s01 = shadowCmp(b + vec2(0.0, uTexel), recv);
            float s11 = shadowCmp(b + vec2(uTexel, uTexel), recv);
            return mix(mix(s00, s10, f.x), mix(s01, s11, f.x), f.y);
          }
          void main() {
            vec4 lc = uLightVP * vec4(vWorld, 1.0);
            vec3 ndc = lc.xyz / lc.w;
            vec2 uv = ndc.xy * 0.5 + 0.5;
            float recv = ndc.z * 0.5 + 0.5;
            float edge = max(abs(ndc.x), abs(ndc.y));
            float inBox = 1.0 - smoothstep(0.82, 1.0, edge);
            float rim = 1.0 - smoothstep(${f1(PLAZA_RADIUS - 4.0)}, ${f1(PLAZA_RADIUS + 2.0)}, length(vXY));
            float shadow = 0.0;
            // outside the shadow box / rim the alpha is 0 anyway: don't sample at all
            if (inBox * rim > 0.0) {
              // quick test: if the centre and 8 points around the filter footprint all agree, so does everything between them
              float q = shadowCmp(uv, recv)
                + shadowCmp(uv + vec2(-2.0, -2.0) * uTexel, recv) + shadowCmp(uv + vec2(0.0, -2.0) * uTexel, recv) + shadowCmp(uv + vec2(2.0, -2.0) * uTexel, recv)
                + shadowCmp(uv + vec2(-2.0, 0.0) * uTexel, recv) + shadowCmp(uv + vec2(2.0, 0.0) * uTexel, recv)
                + shadowCmp(uv + vec2(-2.0, 2.0) * uTexel, recv) + shadowCmp(uv + vec2(0.0, 2.0) * uTexel, recv) + shadowCmp(uv + vec2(2.0, 2.0) * uTexel, recv);
              if (q < 0.5) {
                shadow = 0.0;
              } else if (q > 8.5) {
                shadow = 1.0;
              } else if (uLinear > 0.5) {
                for (int x = -1; x <= 1; x++) {
                  for (int y = -1; y <= 1; y++) {
                    shadow += shadowLinear(uv + vec2(float(x), float(y)) * uTexel, recv);
                  }
                }
                shadow /= 9.0;
              } else {
                for (int x = -2; x <= 2; x++) {
                  for (int y = -2; y <= 2; y++) {
                    shadow += shadowCmp(uv + vec2(float(x), float(y)) * uTexel, recv);
                  }
                }
                shadow /= 25.0;
              }
            }
            gl_FragColor = vec4(0.05, 0.10, 0.20, shadow * uShadowOpacity * inBox * rim);
          }
        `
      });
      shadowOverlay = new THREE.Mesh(new THREE.CircleGeometry(PLAZA_RADIUS + 4.0, 96), shadowMat);
      shadowOverlay.rotation.x = -Math.PI / 2;
      shadowOverlay.position.y = 0.015;
      shadowOverlay.visible = false;
      group.add(shadowOverlay);
    } catch (e) {
      console.warn('[MiiPlaza] shadow overlay unavailable:', e);
      shadowOverlay = null;
      shadowUniforms = null;
    }
    if (shadowUniforms) {
      for (const k of ['tShadow', 'uLightVP', 'uTexel', 'uDepthRange', 'uBias', 'uLinear']) {
        floorUniforms[k] = shadowUniforms[k];
      }
    }

    const centerGeo = new THREE.RingGeometry(4.5, 4.85, 64);
    const centerMat = new THREE.MeshBasicMaterial({ color: 0xc8c8c8, side: THREE.DoubleSide });
    const centerRing = new THREE.Mesh(centerGeo, centerMat);
    centerRing.rotation.x = -Math.PI / 2;
    centerRing.position.y = 0.005;
    group.add(centerRing);

    const shCanvas = document.createElement('canvas');
    shCanvas.width = 128;
    shCanvas.height = 128;
    const sctx = shCanvas.getContext('2d');
    const grad = sctx.createRadialGradient(64, 64, 8, 64, 64, 60);
    grad.addColorStop(0, 'rgba(0, 0, 0, 0.38)');
    grad.addColorStop(0.6, 'rgba(0, 0, 0, 0.15)');
    grad.addColorStop(1, 'rgba(0, 0, 0, 0.0)');
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, 128, 128);
    const shadowTex = new THREE.CanvasTexture(shCanvas);

    return { group, shadowTex, floor, floorUniforms, shadowOverlay, shadowUniforms, basicTex: tileTex, centerRing };
  }

  function extractMiiPayloadStrings(record) {
    const strings = [];
    const seen = new Set();
    function walk(obj, depth) {
      if (!obj || depth > 4) return;
      if (typeof obj === 'string') {
        if (obj.length >= 40 && !seen.has(obj)) {
          seen.add(obj);
          strings.push(obj);
        }
        return;
      }
      if (Array.isArray(obj)) {
        for (const item of obj) walk(item, depth + 1);
        return;
      }
      if (typeof obj === 'object') {
        for (const priorityKey of ['miic', 'data', 'studioData', 'ffsd', 'charInfo', 'miiData', 'bytes', 'raw', 'value']) {
          if (priorityKey in obj) walk(obj[priorityKey], depth + 1);
        }
        for (const k of Object.keys(obj)) {
          walk(obj[k], depth + 1);
        }
      }
    }
    walk(record, 0);
    return strings;
  }

  function decodeBytesFromAny(mc, rawStr) {
    if (typeof mc.decodeHexOrBase64 === 'function') {
      try {
        const b = mc.decodeHexOrBase64(rawStr);
        if (b && b.length > 0) return b;
      } catch (_) {}
    }
    const clean = rawStr.trim();
    if (/^[0-9a-fA-F]+$/.test(clean) && clean.length % 2 === 0) {
      const out = new Uint8Array(clean.length / 2);
      for (let i = 0; i < clean.length; i += 2) {
        out[i / 2] = parseInt(clean.substr(i, 2), 16);
      }
      return out;
    }
    try {
      const b64 = clean.replace(/-/g, '+').replace(/_/g, '/');
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch (_) {
      return null;
    }
  }

  function constructMiiFromRecord(mc, entry) {
    if (!mc.Mii) return null;
    if (entry instanceof mc.Mii) return entry;

    let mii = null;
    const payloadStrings = extractMiiPayloadStrings(entry);

    for (const rawStr of payloadStrings) {
      try {
        const bytes = decodeBytesFromAny(mc, rawStr);
        if (bytes && bytes.length >= 46) {
          const candidate = new mc.Mii(bytes);
          if (candidate) {
            mii = candidate;
            break;
          }
        }
      } catch (_) {}
      try {
        const candidate = new mc.Mii(rawStr);
        if (candidate) {
          mii = candidate;
          break;
        }
      } catch (_) {}
    }

    if (!mii) {
      mii = new mc.Mii();
    }

    const sources = [entry, entry?.additionalInfo, entry?.meta, entry?.extra].filter(
      (s) => s && typeof s === 'object'
    );
    for (const src of sources) {
      for (const key of Object.keys(src)) {
        if (key in mii && src[key] !== undefined && src[key] !== null && typeof src[key] !== 'object') {
          try {
            mii[key] = src[key];
          } catch (_) {}
        }
      }
    }

    return mii;
  }

  // ---- Pants colour -------------------------------------------------------------------------------
  // black (default) / red (favourite) / gold (special) / blue (transferred) / a chosen colour, exactly as the app works it out
  // (Mii.getPantsColor). After the model is built, the pants material of EVERY body type is checked against that colour and
  // corrected if a body / shader left it wrong. Miitomo outfits are left to the app.
  const PANTS_FLAG = (v) => (v === true || v === 1 || v === '1' || v === 'true' ? 1 : 0);
  function resolvePantsColor(mii, info) {
    if (!mii || typeof mii.getPantsColor !== 'function' || !info) return null;
    const keys = ['pantsColor', 'special', 'transferred', 'favorite', 'outfitType'];
    const saved = {};
    for (const k of keys) saved[k] = mii[k];
    try {
      for (const k of ['special', 'transferred', 'favorite']) if (info[k] !== undefined && info[k] !== null) mii[k] = PANTS_FLAG(info[k]);
      for (const k of ['pantsColor', 'outfitType']) if (Number.isFinite(Number(info[k])) && info[k] !== null) mii[k] = Number(info[k]);
      const c = mii.getPantsColor();
      return c && c.length >= 3 ? [c[0], c[1], c[2]] : null;
    } catch (_) {
      return null;
    } finally {
      for (const k of keys) { try { mii[k] = saved[k]; } catch (_) {} }
    }
  }

  function enforcePantsColor(THREE, built, mii, info, idx) {
    try {
      const body = built && built.bodyModel;
      if (!body || typeof body.traverse !== 'function') return;
      const mc = getMC();
      const bodyName = typeof mc.getDefaultBodyModelName === 'function' ? mc.getDefaultBodyModelName() : '';
      if (bodyName === 'miitomo' && Number(info && info.outfitType) > -1) return; // outfits are fine, leave them
      const want = resolvePantsColor(mii, info);
      if (!want) return;
      const report = [];
      body.traverse((o) => {
        if (!o.isMesh || !/^legs_/i.test(o.name || '')) return;
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
          if (!m) continue;
          let cur = null;
          try { cur = m.color; } catch (_) {}
          const r = cur ? (cur.r !== undefined ? cur.r : cur.x) : NaN;
          const g = cur ? (cur.g !== undefined ? cur.g : cur.y) : NaN;
          const b = cur ? (cur.b !== undefined ? cur.b : cur.z) : NaN;
          const diff = Math.abs(r - want[0]) + Math.abs(g - want[1]) + Math.abs(b - want[2]);
          let fixed = false;
          if (!(diff <= 0.02)) {
            try { m.color = new THREE.Color(want[0], want[1], want[2]); fixed = true; } catch (_) {}
          }
          report.push({ mesh: o.name, was: [r, g, b].map((x) => Math.round(x * 100) / 100), fixed });
        }
      });
      if (idx < 3) console.log(`[MiiPlaza] pants (${bodyName}): expected`, want.map((x) => Math.round(x * 100) / 100), 'flags', {
        special: PANTS_FLAG(info && info.special), transferred: PANTS_FLAG(info && info.transferred), favorite: PANTS_FLAG(info && info.favorite), pantsColor: info && info.pantsColor
      }, report);
    } catch (e) {
      console.warn('[MiiPlaza] pants colour check failed:', e);
    }
  }

  function extractRealMiiName(mii, entry, built, idx) {
    const clean = (val) => {
      if (typeof val !== 'string') return '';
      const trimmed = val.replace(/\0/g, '').trim();
      if (!trimmed || trimmed.length > 32) return '';
      return trimmed;
    };

    const candidates = [
      mii?.name,
      mii?.miiName,
      mii?.nickname,
      typeof mii?.getName === 'function' ? mii.getName() : null,
      mii?.info?.name,
      mii?.info?.miiName,
      built?.mii?.name,
      built?.mii?.miiName,
      built?.info?.name,
      entry?.name,
      entry?.miiName,
      entry?.nickname,
      entry?.title,
      entry?.label,
      entry?.meta?.name,
      entry?.additionalInfo?.name,
      entry?.additionalInfo?.miiName
    ];

    for (const c of candidates) {
      const s = clean(c);
      if (s) return s;
    }

    try {
      const ffsd = typeof mii?.export === 'function' ? mii.export('ffsd') : null;
      if (ffsd && ffsd.length >= 0x30) {
        const view = new DataView(ffsd.buffer, ffsd.byteOffset, ffsd.byteLength);
        let chars = '';
        for (let off = 0x1a; off < 0x2e; off += 2) {
          const code = view.getUint16(off, true);
          if (code === 0) break;
          chars += String.fromCharCode(code);
        }
        if (chars.trim()) return chars.trim();
      }
    } catch (_) {}

    return `Mii ${idx + 1}`;
  }

  function mapBodySkeletonBones(THREE, bodyModel) {
    const bones = {};
    const bindQuats = new Map();
    const bindPosY = new Map();
    if (!bodyModel) return { bones, bindQuats, bindPosY };

    bodyModel.traverse((obj) => {
      if (!obj.isBone) return;
      const n = obj.name.toLowerCase();
      bindQuats.set(obj, obj.quaternion.clone());
      bindPosY.set(obj.name.toLowerCase(), obj.position.y);
      if (n === 'head' || n.endsWith('_head') || n.includes('head')) {
        if (!bones.head) bones.head = obj;
      }
      if (n.includes('hip') || n.includes('pelvis') || n.includes('waist') || n === 'skl_root') {
        if (!bones.hip) bones.hip = obj;
      }
    });

    return { bones, bindQuats, bindPosY };
  }

  // Heads face forward by default. Now and then a Mii glances at a nearby Mii.
  const HEAD_LOOK_MAX_YAW = 0.7;   // radians the head may turn toward what it looks at (~40 deg)
  const HEAD_LOOK_RANGE = 7.0;     // only look at Miis closer than this
  const HEAD_LOOK_CHANCE = 0.45;   // chance of glancing at someone each time the timer fires
  const ANIM_TYPES = ['spin', 'jump', 'lookAround', 'nod', 'dance'];

  const CAM_DEFAULT = { angle: 0.45, pitch: 0.44, dist: 28.0 };

  // Picking Miis up by the head
  const HOLD_LIFT = 0.9;            // how high (world units) a held Mii's feet are lifted
  const HOLD_GRAVITY = 26;          // fall speed after letting go
  const DRAG_START_PX = 5;          // pointer travel before a press on a head becomes a grab
  const HELD_HEAD_FOLLOWS_ANIM = true; // true: head shakes with the freak-out clip; false: head stays still
  // Clip-name matching for the "freak out" animation. Strong matches win; weak ones are the backup.
  // The plaza prints every clip name to the console when it opens, so tweak these to taste.
  const FREAKOUT_STRONG = /freak|panic|scare|fright|terror|shock|struggl|flail|dangl|scream|shriek|squirm|thrash|spaz|afraid|horror|cower|startle|tremble|shiver|jitter/i;
  const FREAKOUT_WEAK = /surpris|worr|fear|cry|alarm|dizzy|shake|wiggle|flap|hang|held|grab|carry|lift|pick|angry|tantrum|rage/i;

  function isAirborne(a) {
    return a.state === 'held' || a.state === 'dropping';
  }

  // ---- Performance helpers ---------------------------------------------------------------------
  // The plaza renders the scene up to three times a frame (shadow map, reflection, main view). Three.js re-walks the
  // whole scene's matrices and rebuilds every skeleton's bone matrices (and re-uploads its bone texture) on EVERY one
  // of those calls. Poses don't change between the passes, so this does that work once per frame instead.
  const plazaFrame = { id: 0, active: false };
  const noopUpdateMatrixWorld = function () {};
  // A Mii's bone matrices are only rebuilt once per plaza frame (while a frame's passes are running)
  function patchSkeletonsOncePerFrame(root) {
    root.traverse((o) => {
      const sk = o.isSkinnedMesh && o.skeleton;
      if (!sk || sk._plazaOncePerFrame) return;
      sk._plazaOncePerFrame = true;
      const original = sk.update;
      sk.update = function () {
        if (plazaFrame.active) {
          if (this._plazaFrameId === plazaFrame.id) return;
          this._plazaFrameId = plazaFrame.id;
        }
        original.call(this);
      };
    });
  }

  // Rough "how frantic is this clip" score: total rotation/position range per second.
  function clipEnergy(clip) {
    if (!clip || !Array.isArray(clip.tracks) || !(clip.duration > 0)) return 0;
    let e = 0;
    for (const tr of clip.tracks) {
      if (!tr || !tr.name || !tr.values) continue;
      if (!tr.name.endsWith('.quaternion') && !tr.name.endsWith('.position')) continue;
      const size = typeof tr.getValueSize === 'function' ? tr.getValueSize() : 3;
      for (let c = 0; c < size; c++) {
        let mn = Infinity;
        let mx = -Infinity;
        for (let i = c; i < tr.values.length; i += size) {
          if (tr.values[i] < mn) mn = tr.values[i];
          if (tr.values[i] > mx) mx = tr.values[i];
        }
        if (mx > mn) e += mx - mn;
      }
    }
    return e / clip.duration;
  }

  // Chooses the clips used while a Mii is being held: name match first, then the most frantic
  // of the normal idle clips. Returns [] if nothing is usable (a procedural wiggle takes over).
  function pickFreakoutActions(allActions, idleActions, walkAction, headChecker) {
    const named = (a, re) => re.test(String(a.key)) || !!(a.clip && a.clip.name && re.test(a.clip.name));
    const usable = (a) =>
      a.action !== walkAction &&
      a.duration > 0.25 &&
      !isClipStatic(a.clip) &&
      !BROKEN_POSE_REGEX.test(String(a.key)) &&
      (!headChecker || headChecker.isSane(a));
    for (const re of [FREAKOUT_STRONG, FREAKOUT_WEAK]) {
      const hits = allActions.filter((a) => named(a, re) && usable(a));
      if (hits.length) return hits.map((a) => a.action);
    }
    const idleSet = new Set(idleActions);
    return allActions
      .filter((a) => idleSet.has(a.action))
      .map((a) => ({ a, e: clipEnergy(a.clip) }))
      .sort((x, y) => y.e - x.e)
      .slice(0, 3)
      .map((o) => o.a.action);
  }

  // NOTE: the original repo's BoneScaler sets matrixAutoUpdate = false on every body bone and
  // writes bone.matrix directly each frame, so editing bone.position / bone.quaternion after
  // BoneScaler.apply() has no visible effect. That is why the old hip/head "clamps" are gone:
  // they were silently doing nothing. Bad clips are filtered out instead (below).

  const headSanityCache = new Map();
  const HEAD_DIST_MIN_RATIO = 0.7;
  const HEAD_DIST_MAX_RATIO = 1.4;
  const HEAD_MAX_SAMPLES = 90;
  // Runtime safety net: a Mii is ~1.35 units tall, so a head further than this from the
  // Mii's feet is detached. The clip responsible is blacklisted on the spot.
  const HEAD_MAX_PLAZA_DISTANCE = 2.6;

  function collectClipSampleTimes(clip, duration) {
    const set = new Set([0]);
    if (clip && Array.isArray(clip.tracks)) {
      for (const tr of clip.tracks) {
        if (tr && tr.times) for (let i = 0; i < tr.times.length; i++) set.add(tr.times[i]);
      }
    }
    let times = Array.from(set).filter((t) => t >= 0 && t <= duration).sort((x, y) => x - y);
    if (times.length > HEAD_MAX_SAMPLES) {
      const step = (times.length - 1) / (HEAD_MAX_SAMPLES - 1);
      const picked = [];
      for (let i = 0; i < HEAD_MAX_SAMPLES; i++) picked.push(times[Math.round(i * step)]);
      times = picked;
    }
    return times.map((t) => Math.min(t, duration * 0.9999));
  }

  // Plays every candidate clip frame-by-frame (at its own keyframe times, so short spikes are
  // caught) and checks the head stays attached to the body. Some body-pack clips (A-pose /
  // T-pose style ones, or clips authored for another skeleton) fling the head metres away,
  // and no clip name reveals that, so we measure it. Each sample runs the same pipeline as the
  // render loop: mixer -> BoneScaler.apply -> Dp (head attach).
  function createHeadSanityChecker(THREE, mc, animController, target, skel, built, bodyName, styleKey) {
    const byName = (n) => (target && typeof target.getObjectByName === 'function' ? target.getObjectByName(n) : null);
    const headBone = byName('head') || byName('Head') || (skel && skel.bones && skel.bones.head);
    const hipBone = byName('skl_root') || (skel && skel.bones && skel.bones.hip);
    const mixer = animController && animController.mixer;
    if (!headBone || !hipBone || !mixer || !target) return null;

    const scaler = built && built.boneScaler;
    const bodyScale = built && built.bodyScale;
    const vHead = new THREE.Vector3();
    const vHip = new THREE.Vector3();
    const vModel = new THREE.Vector3();
    const vFoot = new THREE.Vector3();
    const findFoot = (side) => {
      for (const n of [`foot_${side}1`, `foot_${side}`, `ankle_${side}`]) {
        const o = byName(n);
        if (o) return o;
      }
      let found = null;
      if (typeof target.traverse === 'function') {
        target.traverse((o) => {
          if (found || !o.isBone) return;
          const n = o.name.toLowerCase();
          if ((n.includes('foot') || n.includes('ankle')) && (n.includes('_' + side) || n.endsWith(side === 'l' ? 'left' : 'right'))) found = o;
        });
      }
      return found;
    };
    const footL = findFoot('l');
    const footR = findFoot('r');
    // arm chain for the held-pose check: the upper arm and the deepest bone below it (hand / fingers)
    const deepestBone = (root) => {
      let best = null;
      let bestDepth = 0;
      const visit = (o, depth) => {
        if (depth > bestDepth) { best = o; bestDepth = depth; }
        for (const c of o.children) if (c.isBone) visit(c, depth + 1);
      };
      visit(root, 0);
      return best;
    };
    const armL = byName('arm_l1');
    const armR = byName('arm_r1');
    const handL = armL ? deepestBone(armL) : null;
    const handR = armR ? deepestBone(armR) : null;
    const haveArms = !!(armL && armR && handL && handR);
    const armsOutCache = new Map();
    const canAttach = !!(
      typeof mc.Dp === 'function' && built && built.miiGroup && built.bodyModel && built.headModel
    );

    function measure() {
      if (scaler && bodyScale) {
        try { scaler.apply(bodyScale, { x: 1, y: 1, z: 1 }); } catch (_) {}
      }
      target.updateMatrixWorld(true);
      hipBone.getWorldPosition(vHip);
      headBone.getWorldPosition(vHead);
      const out = { bone: vHead.distanceTo(vHip), model: null };
      if (canAttach) {
        try {
          mc.Dp(built.miiGroup, bodyName, built.bodyModel, built.headModel);
          built.miiGroup.updateMatrixWorld(true);
          built.headModel.getWorldPosition(vModel);
          out.model = vModel.distanceTo(vHip);
        } catch (_) {}
      }
      return out;
    }

    try { mixer.stopAllAction(); } catch (_) {}
    const ref = measure();
    if (!(ref.bone > 1e-6)) return null;

    const checker = {
      newlyRejected: [],
      isSane(entry) {
        const cacheKey = `${styleKey}|${entry.key}`;
        if (headSanityCache.has(cacheKey)) return headSanityCache.get(cacheKey);

        let ok = true;
        const action = entry.action;
        const dur = entry.duration || 1;
        try {
          const times = collectClipSampleTimes(entry.clip, dur);
          for (let i = 0; i < times.length && ok; i++) {
            action.reset();
            action.setEffectiveWeight(1);
            action.setEffectiveTimeScale(1);
            action.play();
            action.time = times[i];
            mixer.update(0);
            const m = measure();
            const rb = m.bone / ref.bone;
            if (!(rb >= HEAD_DIST_MIN_RATIO && rb <= HEAD_DIST_MAX_RATIO)) ok = false;
            if (ok && m.model !== null && ref.model !== null && ref.model > 1e-6) {
              const rm = m.model / ref.model;
              if (!(rm >= HEAD_DIST_MIN_RATIO && rm <= HEAD_DIST_MAX_RATIO)) ok = false;
            }
          }
        } catch (_) {
          ok = true; // can't evaluate it; don't throw away a clip over a measuring error
        } finally {
          try { action.stop(); } catch (_) {}
        }

        headSanityCache.set(cacheKey, ok);
        if (!ok) checker.newlyRejected.push(entry.key);
        return ok;
      },
      // True for walk / run / march style clips: the two feet take turns lifting, several times a second.
      // Names don't always say so, so this measures the actual foot heights across the clip.
      isStepping(entry) {
        if (!footL || !footR) return false;
        const cacheKey = `${styleKey}|${entry.key}`;
        if (steppingCache.has(cacheKey)) return steppingCache.get(cacheKey);
        const action = entry.action;
        const dur = entry.duration || 1;
        const N = 20;
        const hL = [];
        const hR = [];
        try {
          for (let i = 0; i < N; i++) {
            action.reset();
            action.setEffectiveWeight(1);
            action.setEffectiveTimeScale(1);
            action.play();
            action.time = (i / N) * dur;
            mixer.update(0);
            measure();
            footL.getWorldPosition(vFoot);
            hL.push(vFoot.y);
            footR.getWorldPosition(vFoot);
            hR.push(vFoot.y);
          }
        } catch (_) {
          hL.length = 0;
        } finally {
          try { action.stop(); } catch (_) {}
        }
        let stepping = false;
        if (hL.length === N) {
          const unit = ref.bone; // head-to-hip distance = the body-size yardstick
          const range = (arr) => Math.max(...arr) - Math.min(...arr);
          const liftOk = Math.min(range(hL), range(hR)) / unit > 0.10;
          let last = 0;
          let first = 0;
          let switches = 0;
          for (let i = 0; i < N; i++) {
            const d = (hL[i] - hR[i]) / unit;
            const sgn = d > 0.06 ? 1 : d < -0.06 ? -1 : 0;
            if (sgn !== 0 && sgn !== last) {
              if (last !== 0) switches++;
              else first = sgn;
              last = sgn;
            }
          }
          // the cycle wraps around, so count the switch between the last and first sample too
          if (first !== 0 && last !== 0 && first !== last) switches++;
          stepping = liftOk && switches >= 2 && switches / dur >= 1.3;
        }
        steppingCache.set(cacheKey, stepping);
        return stepping;
      },
      // For held poses: true when both arms stick out sideways (T-pose / A-pose style), false when they don't,
      // null when it can't be told (no arm bones). Averaged over a few samples.
      isArmsOut(entry) {
        if (!haveArms) return null;
        const cacheKey = `${styleKey}|${entry.key}`;
        if (armsOutCache.has(cacheKey)) return armsOutCache.get(cacheKey);
        const action = entry.action;
        const dur = entry.duration || 1;
        const N = 5;
        const vA = new THREE.Vector3();
        const vB = new THREE.Vector3();
        const level = (shoulder, hand) => {
          shoulder.getWorldPosition(vA);
          hand.getWorldPosition(vB);
          const len = vA.distanceTo(vB);
          return len > 1e-6 ? Math.abs(vA.y - vB.y) / len : null; // 0 = horizontal, 1 = straight up/down
        };
        let sumL = 0;
        let sumR = 0;
        let n = 0;
        let result = null;
        try {
          for (let i = 0; i < N; i++) {
            action.reset();
            action.setEffectiveWeight(1);
            action.setEffectiveTimeScale(1);
            action.play();
            action.time = Math.min((i / N) * dur, dur * 0.9999);
            mixer.update(0);
            measure();
            const l = level(armL, handL);
            const r = level(armR, handR);
            if (l === null || r === null) continue;
            sumL += l;
            sumR += r;
            n++;
          }
          if (n) result = sumL / n < ARMS_OUT_LEVEL && sumR / n < ARMS_OUT_LEVEL;
        } catch (_) {
          result = null;
        } finally {
          try { action.stop(); } catch (_) {}
        }
        armsOutCache.set(cacheKey, result);
        return result;
      },
      finish() {
        try { mixer.stopAllAction(); } catch (_) {}
        try { measure(); } catch (_) {} // restore bone matrices + re-seat the head
      }
    };
    return checker;
  }

  // MII_PLAZA_DISTANCE_LOD_STAGE2
  // Resource indices match Mii Creator: Low=0, Middle=1, High=2.
  // Thresholds are deliberately separated for downgrade/upgrade hysteresis.
  function choosePlazaResourceLod(maxType, distance, currentType = null, distanceScale = 100) {
    const max = Math.max(0, Math.min(2, Math.round(Number(maxType) || 0)));
    const scale = Math.max(0.5, Math.min(2, (Number(distanceScale) || 100) / 100));
    const d = Math.max(0, Number(distance) || 0) / scale;
    if (max === 0) return 0;
    if (max === 1) {
      if (currentType === 0) return d < 29 ? 1 : 0;
      return d > 34 ? 0 : 1;
    }
    if (currentType === 0) {
      if (d < 15) return 2;
      return d < 32 ? 1 : 0;
    }
    if (currentType === 1) {
      if (d > 39) return 0;
      return d < 15 ? 2 : 1;
    }
    if (currentType === 2) {
      if (d > 39) return 0;
      return d > 22 ? 1 : 2;
    }
    if (d > 39) return 0;
    return d > 22 ? 1 : 2;
  }

  // Shared base display scale calibrated from the first Mii in this plaza.
  let plazaBaseDisplayScale = null;

  // Shared head-size reference for this plaza session. Independent of total Mii height.
  let plazaHeadReferenceSize = null;

  // Measure the rendered mesh bounds, including the current pose of skinned meshes.
  // This avoids the stale bind-pose bounds returned by a normal Box3 on some body packs.
  function measureMiiBounds(THREE, root) {
    const box = new THREE.Box3();
    const vertex = new THREE.Vector3();
    let found = false;
    root.updateMatrixWorld(true);
    root.traverse((obj) => {
      if (!obj.isMesh || obj.visible === false || !obj.geometry) return;
      const position = obj.geometry.attributes && obj.geometry.attributes.position;
      if (!position) return;
      for (let i = 0; i < position.count; i++) {
        vertex.fromBufferAttribute(position, i);
        if (obj.isSkinnedMesh && typeof obj.applyBoneTransform === 'function') {
          obj.applyBoneTransform(i, vertex);
        }
        vertex.applyMatrix4(obj.matrixWorld);
        box.expandByPoint(vertex);
        found = true;
      }
    });
    if (!found) box.setFromObject(root);
    return box;
  }

  // Lowest point of the *skinned* body mesh (what you actually see), in world space.
  // The old grounding used the un-skinned bounding box, which ignores BoneScaler's
  // height/build scaling, so shorter Miis ended up hovering.
  function measureLowestSkinnedY(THREE, root) {
    root.updateMatrixWorld(true);
    const v = new THREE.Vector3();
    let minY = Infinity;
    root.traverse((obj) => {
      if (!obj.isSkinnedMesh || obj.visible === false || !obj.geometry || !obj.skeleton) return;
      if (typeof obj.applyBoneTransform !== 'function') return;
      const pos = obj.geometry.attributes && obj.geometry.attributes.position;
      if (!pos) return;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i);
        obj.applyBoneTransform(i, v);
        v.applyMatrix4(obj.matrixWorld);
        if (v.y < minY) minY = v.y;
      }
    });
    return minY;
  }

  // Clips that are really just the A-pose / T-pose / bind pose (by name, or by having
  // essentially no motion at all). Edit BROKEN_POSE_REGEX if one still slips through;
  // the excluded clip names are printed to the console when the plaza opens.
  // Remembers which clips were measured as walking/running in place (per body style)
  const steppingCache = new Map();
  const BROKEN_POSE_REGEX =
    /(^|[^a-z])[ta][-_ .]?pose|bind[-_ .]?pose|ref(erence)?[-_ .]?pose|rest[-_ .]?pose|default[-_ .]?pose/i;
  const STATIC_CLIP_EPSILON = 0.01;

  function isClipStatic(clip) {
    if (!clip || !Array.isArray(clip.tracks) || clip.tracks.length === 0) return false;
    for (const track of clip.tracks) {
      const vals = track && track.values;
      if (!vals || vals.length === 0) continue;
      const size =
        typeof track.getValueSize === 'function'
          ? track.getValueSize()
          : vals.length / ((track.times && track.times.length) || 1);
      for (let c = 0; c < size; c++) {
        let mn = Infinity;
        let mx = -Infinity;
        for (let i = c; i < vals.length; i += size) {
          if (vals[i] < mn) mn = vals[i];
          if (vals[i] > mx) mx = vals[i];
        }
        if (mx - mn > STATIC_CLIP_EPSILON) return false;
      }
    }
    return true;
  }

  function isBrokenPoseClip(clip, keyStr) {
    if (BROKEN_POSE_REGEX.test(String(keyStr))) return true;
    if (clip && clip.name && BROKEN_POSE_REGEX.test(String(clip.name))) return true;
    return isClipStatic(clip);
  }

  // Walk / run style cycles. They stay available for walking and for held Miis, but are kept out of the
  // random idle pool. Edit this if one slips through (removed names are printed to the console).
  const LOCOMOTION_CLIP_REGEX = /walk|jog|sprint|trot|gallop|stride|locomot|march|dash|(?<!d)run(?!k)/i;
  function isLocomotionClip(clip, keyStr) {
    if (LOCOMOTION_CLIP_REGEX.test(String(keyStr))) return true;
    return !!(clip && clip.name && LOCOMOTION_CLIP_REGEX.test(String(clip.name)));
  }

  // Strict check for standing, grounded animations:
  // Excludes drop-ins, entrances, floating/hovering clips, sitting/lying/kneeling clips,
  // and any clip whose root/hip drifts far above or below the bind-pose floor height.
  function isClipUnsafeForPlazaIdle(clip, keyStr, bindPosYMap) {
    const k = keyStr.toLowerCase();
    const bannedNames = [
      'send', 'receive', 'drop', 'fall', 'enter', 'entry', 'intro',
      'spawn', 'land', 'appear', 'jumpin', 'lie', 'sleep', 'dead', 'ground',
      'crawl', 'sit', 'kneel', 'crouch', 'squat', 'kick', 'back', 'fly', 'sky',
      'dive', 'roll', 'tumble', 'trip', 'slip', 'collapse', 'faint', 'down',
      'float', 'hover', 'swim', 'zero'
    ];
    if (bannedNames.some((bad) => k.includes(bad))) return true;

    if (!clip || !Array.isArray(clip.tracks)) return false;

    for (const track of clip.tracks) {
      if (!track || !track.name || !track.name.endsWith('.position')) continue;
      const rawBone = track.name.split('.')[0];
      const boneName = rawBone.toLowerCase();
      if (
        boneName.includes('root') ||
        boneName.includes('hip') ||
        boneName.includes('pelvis') ||
        boneName.includes('waist') ||
        boneName === 'm' ||
        boneName === 'f'
      ) {
        const vals = track.values;
        if (vals && vals.length >= 6) {
          let minY = Infinity;
          let maxY = -Infinity;
          for (let i = 1; i < vals.length; i += 3) {
            const y = vals[i];
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }

          // Reject drop-in / high jump animations
          if (maxY - minY > 12) return true;

          // Check against bind-pose height so Miis neither float high above floor nor sink below it
          const restY = bindPosYMap?.get(boneName);
          if (typeof restY === 'number' && restY > 0) {
            if (minY < restY * 0.82) return true;
            if (maxY > restY * 1.25) return true;
          } else if (typeof restY === 'number') {
            // a child bone sitting at or below its parent (the Wii "hip" is at y = -1.9): nothing sensible to compare with
          } else if (maxY - minY > 0.5) {
            if (minY < -1.0 || maxY > 12.0) return true;
          }
        }
      }
    }

    return false;
  }

  // Does the clip end where it starts? Clips that do not would visibly snap back when looped, so they play once instead.
  const clipLoopCache = new WeakMap();
  function clipLoopsSmoothly(clip) {
    if (!clip || !Array.isArray(clip.tracks) || !clip.tracks.length) return true;
    if (clipLoopCache.has(clip)) return clipLoopCache.get(clip);

    // Compare the pose actually sampled at the loop boundary, not merely the final
    // stored keyframe. Some packs end tracks before clip.duration, which makes the
    // old first/last-array comparison miss the snap that Three.js produces on wrap.
    const duration = Number.isFinite(clip.duration) && clip.duration > 0 ? clip.duration : 0;
    let big = false;
    let soft = 0;

    for (const tr of clip.tracks) {
      if (!tr || !tr.values || !tr.values.length) continue;
      const size = typeof tr.getValueSize === 'function' ? tr.getValueSize() : 3;
      if (tr.values.length < size * 2) continue;

      let first = null;
      let last = null;
      try {
        if (typeof tr.createInterpolant === 'function') {
          const interpolant = tr.createInterpolant();
          first = Array.from(interpolant.evaluate(0));
          last = Array.from(interpolant.evaluate(duration));
        }
      } catch (_) {}
      if (!first || !last || first.length < size || last.length < size) {
        const v = tr.values;
        first = Array.from(v).slice(0, size);
        last = Array.from(v).slice(v.length - size);
      }

      if (size === 4) {
        let dot = 0;
        for (let c = 0; c < 4; c++) dot += first[c] * last[c];
        const ang = 2 * Math.acos(Math.min(1, Math.abs(dot)));
        if (ang > LOOP_JUMP_ANGLE) big = true;
        else if (ang > LOOP_JUMP_SOFT) soft++;
      } else {
        let range = 0;
        let jump = 0;
        const values = tr.values;
        for (let c = 0; c < size; c++) {
          let mn = Infinity;
          let mx = -Infinity;
          for (let i = c; i < values.length; i += size) {
            const n = values[i];
            if (n < mn) mn = n;
            if (n > mx) mx = n;
          }
          range = Math.max(range, mx - mn);
          jump = Math.max(jump, Math.abs(first[c] - last[c]));
        }
        if (range > 1e-4 && jump > range * LOOP_JUMP_POS && jump > range * 0.5) big = true;
        else if (range > 1e-4 && jump > range * LOOP_JUMP_POS) soft++;
      }
      if (big) break;
    }

    const ok = !big && soft < LOOP_JUMP_COUNT;
    clipLoopCache.set(clip, ok);
    return ok;
  }

  function isActionBlacklisted(actor, action) {
    const key = actor.actionKeys && actor.actionKeys.get(action);
    return key !== undefined && headSanityCache.get(`${actor.styleKey}|${key}`) === false;
  }

  function nextFromShuffleBag(actor) {
    if (!actor.idleActions || actor.idleActions.length === 0) return null;
    // another Mii may have discovered a bad clip since this one's list was built
    actor.idleActions = actor.idleActions.filter((a) => !isActionBlacklisted(actor, a));
    if (actor.idleActions.length === 0) return null;

    if (!actor.idleBag || actor.idleBag.length === 0) {
      actor.idleBag = actor.idleActions.slice();
      if (actor.standActions && IDLE_STAND_WEIGHT > 1) { // the plain standing idle is a bit more common
        for (const act of actor.idleActions) {
          if (actor.standActions.has(act)) for (let w = 1; w < IDLE_STAND_WEIGHT; w++) actor.idleBag.push(act);
        }
      }
      for (let i = actor.idleBag.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = actor.idleBag[i];
        actor.idleBag[i] = actor.idleBag[j];
        actor.idleBag[j] = tmp;
      }
      if (actor.idleBag.length > 1 && actor.idleBag[actor.idleBag.length - 1] === actor.currentAction) {
        const first = actor.idleBag[0];
        actor.idleBag[0] = actor.idleBag[actor.idleBag.length - 1];
        actor.idleBag[actor.idleBag.length - 1] = first;
      }
    }
    let next = actor.idleBag.pop();
    while (next && isActionBlacklisted(actor, next)) next = actor.idleBag.pop();
    if (next && next === actor.currentAction && actor.idleBag.length) { // don't repeat the clip that is already playing
      const alt = actor.idleBag.pop();
      actor.idleBag.unshift(next);
      next = alt;
    }
    return next || null;
  }

  // One quad + one material shared by every Mii's blob shadow (was one of each per Mii).
  const shadowParts = new WeakMap();
  function getShadowParts(THREE, tex) {
    let p = shadowParts.get(tex);
    if (!p) {
      p = {
        geo: new THREE.PlaneGeometry(0.75, 0.75),
        mat: new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
      };
      shadowParts.set(tex, p);
    }
    return p;
  }
  function disposeShadowParts(tex) {
    const p = tex && shadowParts.get(tex);
    if (!p) return;
    p.geo.dispose();
    p.mat.dispose();
    tex.dispose();
    shadowParts.delete(tex);
  }

  let allBodyModelsLoaded = false;
  async function ensureAllBodyModelsLoaded(mc) {
    if (allBodyModelsLoaded) return;
    allBodyModelsLoaded = true;
    try {
      if (typeof mc.loadBodyModels === 'function') {
        await mc.loadBodyModels();
      } else if (typeof mc.loadFFLResources === 'function') {
        await mc.loadFFLResources(true);
      }
    } catch (e) {
      console.warn('[MiiPlaza] loadBodyModels() warning:', e);
    }
  }

  // Face-mask meshes (the flat decal holding eyes/brows/mouth) must not be drawn into the shadow
  // map: they sit just in front of the faceline and produce wrong shadows. In FFL the mask is
  // modulateType 6 (FFL_MODULATE_TYPE_SHAPE_MASK); names are checked as a fallback.
  const FFL_MODULATE_SHAPE_MASK = 6;
  function isFaceMaskMesh(obj) {
    if (!obj || !obj.isMesh) return false;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const ud = [obj.userData, ...mats.map((m) => m && m.userData)];
    for (const u of ud) {
      if (u && u.modulateType === FFL_MODULATE_SHAPE_MASK) return true;
    }
    const names = [obj.name, ...mats.map((m) => m && m.name)];
    return names.some((n) => typeof n === 'string' && /mask/i.test(n));
  }

  function collectFaceMaskMeshes(root, idx) {
    const out = [];
    if (!root) return out;
    root.traverse((o) => { if (isFaceMaskMesh(o)) out.push(o); });
    if (idx === 0) {
      if (out.length) {
        console.log(`[MiiPlaza] Face-mask meshes excluded from shadow map: ${out.length}`);
      } else {
        const info = [];
        root.traverse((o) => {
          if (o.isMesh && !o.isSkinnedMesh) {
            info.push({ name: o.name, mat: o.material && o.material.name, userData: o.userData });
          }
        });
        console.warn('[MiiPlaza] No face-mask mesh found; adjust isFaceMaskMesh(). Head meshes:', info);
      }
    }
    return out;
  }

  async function buildFullMiiActor(THREE, entry, shadowTex, idx, requestedLodType = null) {
    const mc = getMC();
    const wrapper = new THREE.Group();
    let miiRoot = null;
    let built = null;
    let animController = null;
    let walkAction = null;
    let walkProc = null;   // 'legs' | 'waddle' when this body has no walk clip
    let walkBase = null;   // pose played underneath the procedural walk
    const standActionsOut = new Set(); // the plain standing idles (Wait / GWait): picked more often
    const staticActionsOut = new Set(); // idle clips that are single held poses (see the idle pool below)
    let idleActions = [];
    let allActions = [];
    let miiDisplayName = '';
    let miiObj = null;
    let actorLodResourceType = null;
    let actorBodyModelName = null;
    const actionKeys = new Map();
    let actorStyleKey = 0;
    let headBone = null;
    let headBind = null;
    let grabActions = [];

    try {
      if (typeof mc.waitForFFLResources === 'function') {
        await mc.waitForFFLResources();
      }
      await ensureAllBodyModelsLoaded(mc);

      const mii = constructMiiFromRecord(mc, entry);
      miiObj = mii;

      if (mii && typeof mc.createMiiModel === 'function') {
        const shaderType =
          (typeof mc.getCurrentShaderType === 'function' ? mc.getCurrentShaderType() : null) ||
          localStorage.getItem('shaderType') ||
          'wiiu';

        const additionalInfo =
          typeof mc.getAdditionalInfo === 'function'
            ? mc.getAdditionalInfo(mii)
            : {
                hatType: -1,
                acceType: -1,
                outfitType: -1,
                outfitVariant: 0
              };

        const sources = [entry, entry?.additionalInfo, entry?.meta].filter((s) => s && typeof s === 'object');
        for (const src of sources) {
          for (const k of [
            'outfitType', 'outfitVariant', 'eyeSclera', 'favorite', 'gender',
            'hatCommonColor', 'hatFavoriteColor', 'hatSecondaryColor', 'hatTertiaryColor', 'hatType',
            'pantsColor', 'shirtColor', 'shoesColor', 'special', 'transferred', 'facePaintColor',
            'personality', 'favoriteColor', 'hairTipColor', 'eyeRColor', 'mouthRotate', 'eyeShine',
            'hairTipX', 'hairTipY', 'hairColor', 'hairType',
            'acceType', 'accePrimaryColor', 'acceSecondaryColor', 'acceTertiaryColor', 'acceVariant'
          ]) {
            if (src[k] !== undefined && src[k] !== null) {
              additionalInfo[k] = src[k];
            }
          }
        }

        const studioBytes = typeof mii.export === 'function' ? mii.export('studioData') : null;
      let selectedResourceType = 2;
      try {
        if (typeof mc.getSelectedFFLResourceType === 'function') {
          selectedResourceType = Math.max(0, Math.min(2, Math.round(Number(await mc.getSelectedFFLResourceType()) || 0)));
        }
      } catch (_) {}
      let effectiveLodType = requestedLodType == null
        ? selectedResourceType
        : Math.max(0, Math.min(selectedResourceType, Math.round(Number(requestedLodType) || 0)));
      let fflModule = typeof mc.getFFLModule === 'function' ? mc.getFFLModule() : undefined;
      if (effectiveLodType < selectedResourceType && typeof mc.createFFLModuleForResourceType === 'function') {
        try {
          fflModule = await mc.createFFLModuleForResourceType(effectiveLodType);
        } catch (lodError) {
          console.warn('[MiiPlaza] Could not initialize lower-detail FFL resource; keeping selected quality:', lodError);
          effectiveLodType = selectedResourceType;
          fflModule = typeof mc.getFFLModule === 'function' ? mc.getFFLModule() : undefined;
        }
      } else if (effectiveLodType < selectedResourceType) {
        // Without the independent module bridge, never pretend a lower tier was applied.
        effectiveLodType = selectedResourceType;
      }
      actorLodResourceType = effectiveLodType;
      const options = {
          data: studioBytes || entry.data || entry.studioData,
          additionalInfo,
          drawBody: true,
          // open eyes, plus a blink mask for each Mii unless blinking is switched off (then it is never loaded)
          expression: plazaRuntime.blinking ? [0, BLINK_EXPRESSION] : [0],
          module: fflModule,
          renderer: typeof mc.getSharedRenderer === 'function' ? mc.getSharedRenderer() : undefined,
          type: 0,
          isTemporary: false,
          shaderType
        };

        built = await mc.createMiiModel(options);
        miiDisplayName = extractRealMiiName(mii, entry, built, idx);
        enforcePantsColor(THREE, built, mii, additionalInfo, idx);

        if (built?.miiGroup) {
          miiRoot = built.miiGroup;
        } else if (built?.scene) {
          const extracted = new THREE.Group();
          while (built.scene.children.length > 0) {
            const child = built.scene.children[0];
            if (child.isLight) built.scene.remove(child);
            else extracted.add(child);
          }
          miiRoot = extracted;
        } else if (built?.model || built?.root || built?.isObject3D) {
          miiRoot = built.model || built.root || built;
        }

        if (miiRoot) {
          miiRoot.traverse((obj) => {
            if (obj.isMesh && obj.material) {
              obj.frustumCulled = false;
            }
          });
        }

        if (built?.charModel && typeof built.charModel.setExpression === 'function') {
          try { built.charModel.setExpression(0); } catch (_) {}
        }

        const bodyModels = typeof mc.getBodyModels === 'function' ? mc.getBodyModels() : null;
        const defaultBodyName = typeof mc.getDefaultBodyModelName === 'function' ? mc.getDefaultBodyModelName() : null;
        const bodyTypeNames = { 0: defaultBodyName, 1: 'wiiu', 2: 'miitomo', 3: 'wii', 4: 'switch', 5: 'streetpass' };
        const rawBodyType = Number(additionalInfo && additionalInfo.bodyType);
        const requestedBodyName = Number.isFinite(rawBodyType) && rawBodyType >= 0 ? bodyTypeNames[rawBodyType] : defaultBodyName;
        const bodyName = requestedBodyName && bodyModels && bodyModels.has(requestedBodyName) ? requestedBodyName : defaultBodyName;
        actorBodyModelName = bodyName;
        const styleKey = mii.gender !== undefined ? mii.gender : 0;

        let bodyModelBase = null;
        if (bodyModels && bodyName && bodyModels.has && bodyModels.has(bodyName)) {
          const styleMap = bodyModels.get(bodyName);
          if (styleMap && styleMap.has) {
            bodyModelBase = styleMap.get(styleKey) || styleMap.get(0) || Array.from(styleMap.values())[0];
          }
        }

        const skelMapPreview = mapBodySkeletonBones(THREE, built?.bodyModel || miiRoot);
        const animTarget = built?.bodyModel || miiRoot;

        if (bodyModelBase && animTarget && typeof mc.AnimationController === 'function') {
          if (typeof bodyModelBase.unBindPose === 'function') {
            try { bodyModelBase.unBindPose(); } catch (_) {}
          }
          animController = new mc.AnimationController(bodyModelBase, animTarget);

          // Rest rotation of the head bone = "looking straight ahead". Captured now, before any
          // clip has played, so it can't be polluted by animation sampling.
          if (animTarget.getObjectByName) {
            headBone = animTarget.getObjectByName('head') || animTarget.getObjectByName('Head') || null;
            if (headBone) headBind = headBone.quaternion.clone();
          }

          const seenClipKeys = new Set();
          for (const [clipKey, action] of animController.actions.entries()) {
            const keyStr = String(clipKey);
            const clip = action.getClip ? action.getClip() : null;
            const duration = clip ? clip.duration : 1;
            action.enabled = true;
            action.setEffectiveWeight(1);
            allActions.push({ key: keyStr, action, clip, duration });
            seenClipKeys.add(`${bodyName}:${keyStr}`);
          }

          // Walking animation. Miitomo (and any body we don't know): the 4th clip from the end, as before.
          // Wii: its own "Pose.04" walk cycle. Wii U / Switch / StreetPass have no walk clip, so they use a
          // procedural walk (see applyProceduralWalk) on top of their "Wait" pose.
          const bodyKey = String(bodyName || '').toLowerCase();
          const ownClips = Array.isArray(built?.bodyModelAnimations) ? built.bodyModelAnimations : [];
          const actionForClip = (clip) => {
            if (!clip) return null;
            const found = allActions.find((e) => e.clip === clip);
            if (found) return found.action;
            const act = animController.mixer.clipAction(clip);
            act.enabled = true;
            act.setEffectiveWeight(1);
            return act;
          };
          if (bodyKey !== 'miitomo' && WALK_PROC_BY_BODY[bodyKey]) {
            const wanted = WALK_CLIP_BY_BODY[bodyKey];
            if (wanted) walkAction = actionForClip(ownClips.find((c) => c && c.name === wanted));
            if (!walkAction) {
              walkProc = WALK_PROC_BY_BODY[bodyKey];
              const waitEntry = allActions.find((e) => e.clip && e.clip.name === 'Wait') || allActions.find((e) => /wait/i.test(e.key));
              walkBase = waitEntry ? waitEntry.action : null;
            }
          } else {
            if (ownClips.length >= 4) walkAction = actionForClip(ownClips[ownClips.length - 4]);
            if (!walkAction && allActions.length >= 4) walkAction = allActions[allActions.length - 4].action;
          }

          // IMPORTANT: do not register clips from other body-model packs on this Mii's mixer.
          // Each body pack has its own skeleton paths and clip bindings. Creating cross-pack
          // actions here can leave invalid PropertyMixer bindings in Three.js; an LOD rebuild
          // then exposes them when an action is activated. This controller is intentionally
          // limited to the selected body's own bodyModelBase.clips and bodyModelAnimations.

          // Only keep clips that belong on THIS skeleton. The packs use different bone names, rest poses and
          // scales (Miitomo: Skl_Root / Leg_1_L, Wii / Wii U / Switch: skl_root / foot_l1, StreetPass has no legs),
          // so a clip from another pack either does not bind (T-pose) or twists the body. On the Wii / Wii U /
          // Switch / StreetPass bodies only the body's own pack is used; every clip must also bind to the bones.
          if (FILTER_UNFIT_CLIPS && THREE.PropertyBinding && THREE.PropertyBinding.findNode) {
            const nodeOk = new Map();
            const bindsHere = (clip) => {
              if (!clip || !clip.tracks || !clip.tracks.length) return false;
              let ok = 0;
              for (const tr of clip.tracks) {
                let nn = '';
                try { nn = THREE.PropertyBinding.parseTrackName(tr.name).nodeName; } catch (_) { nn = String(tr.name).split('.')[0]; }
                if (!nodeOk.has(nn)) {
                  let f = null;
                  try { f = THREE.PropertyBinding.findNode(animTarget, nn); } catch (_) {}
                  nodeOk.set(nn, !!f);
                }
                if (nodeOk.get(nn)) ok++;
              }
              return ok / clip.tracks.length >= 0.8;
            };
            const keep = allActions.filter((e) => {
              if (e.action === walkAction || e.action === walkBase) return true;
              if (e.fromPack && e.fromPack.toLowerCase() !== bodyKey) return false;
              return bindsHere(e.clip);
            });
            if (keep.length >= 1) {
              if (idx === 0) console.log(`[MiiPlaza] ${allActions.length - keep.length} of ${allActions.length} clips do not fit the "${bodyKey}" skeleton and were dropped.`);
              allActions.length = 0;
              allActions.push(...keep);
            }
          }

          // Keep only grounded, non-floating animated clips (duration > 0.35s excludes single-frame poses)
          for (const entry of allActions) actionKeys.set(entry.action, entry.key);
          actorStyleKey = styleKey;
          const headChecker = createHeadSanityChecker(
            THREE, mc, animController, animTarget, skelMapPreview, built, bodyName || 'wiiu', styleKey
          );
          const brokenPoseKeys = [];
          const staticPoseKeys = [];
          const staticActions = staticActionsOut; // held poses: no motion of their own, so they get some movement added on top
          const allowHeldPoses = bodyKey !== 'miitomo';
          idleActions = allActions
            .filter((a) => {
              if (a.action === walkAction) return false;
              if (BROKEN_POSE_REGEX.test(String(a.key)) || (a.clip && a.clip.name && BROKEN_POSE_REGEX.test(String(a.clip.name)))) {
                brokenPoseKeys.push(a.key);
                return false;
              }
              const held = isClipStatic(a.clip);
              if (held) {
                // A single held pose is a fine idle unless it is really the T-pose / bind pose (arms stuck out sideways)
                if (!allowHeldPoses) {
                  brokenPoseKeys.push(a.key);
                  return false;
                }
                if (headChecker && headChecker.isArmsOut(a) === true) {
                  brokenPoseKeys.push(`${a.key} (arms out)`);
                  return false;
                }
              } else if (a.duration <= 0.35) {
                return false;
              }
              if (isClipUnsafeForPlazaIdle(a.clip, a.key, skelMapPreview.bindPosY)) return false;
              if (headChecker && !headChecker.isSane(a)) return false; // head flies off the body
              if (held) {
                staticActions.add(a.action);
                staticPoseKeys.push(a.key);
              }
              return true;
            })
            .map((a) => a.action);

          grabActions = pickFreakoutActions(allActions, idleActions, walkAction, headChecker);

          // Held Miis above keep using every clip; the random idle pool drops walk/run cycles.
          const idleSetAll = new Set(idleActions);
          const locomotionKeys = [];
          const idleNoLocomotion = allActions
            .filter((e) => idleSetAll.has(e.action))
            .filter((e) => {
              if (isLocomotionClip(e.clip, e.key) || (!staticActions.has(e.action) && headChecker && headChecker.isStepping(e))) {
                locomotionKeys.push(e.key);
                return false;
              }
              return true;
            })
            .map((e) => e.action);
          if (idleNoLocomotion.length) idleActions = idleNoLocomotion;
          if (idx === 0 && locomotionKeys.length) {
            console.log('[MiiPlaza] Removed walk/run/stepping-in-place cycles from the idle pool:', locomotionKeys);
          }
          if (idx === 0) {
            console.log(
              '[MiiPlaza] Clips used while a Mii is held:',
              allActions.filter((a) => grabActions.includes(a.action)).map((a) => a.key)
            );
            console.log('[MiiPlaza] All clip names:', allActions.map((a) => a.key));
          }

          if (headChecker) {
            headChecker.finish();
            if (headChecker.newlyRejected.length) {
              console.log(
                `[MiiPlaza] Removed ${headChecker.newlyRejected.length} clips that detach the head from the body:`,
                headChecker.newlyRejected
              );
            }
          }

          if (idx === 0 && brokenPoseKeys.length) {
            console.log('[MiiPlaza] Removed A/T/static pose clips from idle list:', brokenPoseKeys);
          }

          if (idx === 0) {
            console.log(
              `[MiiPlaza] Loaded ${idleActions.length} grounded idle animations across all body models:`,
              allActions.filter((a) => idleActions.includes(a.action)).map((a) => a.key)
            );
          }

          // Packs that are mostly held poses: keep the standing "Wait" pose (the one the procedural walk is built on)
          // in the pool when there is hardly anything else, and never leave a Mii without a base pose.
          if (allowHeldPoses && walkBase && idleActions.length < 3 && !idleActions.includes(walkBase)) {
            idleActions.push(walkBase);
            if (isClipStatic(walkBase.getClip())) staticActions.add(walkBase);
          }
          if (idleActions.length === 0) {
            const waitFallback = allActions.find((a) => {
              const k = a.key.toLowerCase();
              return (k.endsWith('wait') || k.endsWith('gwait')) && !BROKEN_POSE_REGEX.test(String(a.key));
            });
            if (waitFallback) {
              idleActions.push(waitFallback.action);
              if (isClipStatic(waitFallback.clip)) staticActions.add(waitFallback.action);
            }
          }
          if (idx === 0) {
            console.log(
              `[MiiPlaza] Idle pool for the "${bodyKey}" body: ${idleActions.length} clips, ${staticActions.size} of them held poses.`,
              staticPoseKeys.length ? { heldPoses: staticPoseKeys } : ''
            );
          }
          for (const e of allActions) {
            if (!idleActions.includes(e.action)) continue;
            if (/(^|:)g?wait$/i.test(String(e.key)) || (e.clip && /^g?wait$/i.test(e.clip.name || ''))) standActionsOut.add(e.action);
          }
        }
      } else {
        miiDisplayName = extractRealMiiName(mii, entry, null, idx);
      }
    } catch (err) {
      console.error('[MiiPlaza] createMiiModel failed:', err, entry);
      if (!miiDisplayName) miiDisplayName = `Mii ${idx + 1}`;
    }

    if (!miiRoot) {
      miiRoot = new THREE.Group();
      const shirtMat = new THREE.MeshLambertMaterial({ color: 0x1f59d1 });
      const skinMat = new THREE.MeshLambertMaterial({ color: 0xfad6ba });
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.21, 0.42, 20), shirtMat);
      torso.position.y = 0.62;
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.25, 24, 20), skinMat);
      head.position.y = 1.1;
      miiRoot.add(torso, head);
    }

    // Calibrate ONE shared display scale from the first Mii's unscaled model.
    // Do not fit every Mii separately: doing that would erase genuine height
    // differences and let head/accessory geometry change the body scale.
    try {
      if (!Number.isFinite(plazaBaseDisplayScale) || plazaBaseDisplayScale <= 0) {
        miiRoot.updateMatrixWorld(true);
        const baseBounds = new THREE.Box3().setFromObject(miiRoot);
        const baseSize = new THREE.Vector3();
        baseBounds.getSize(baseSize);
        if (Number.isFinite(baseSize.y) && baseSize.y > 0.001) {
          plazaBaseDisplayScale = 1.35 / baseSize.y;
          console.log(`[MiiPlaza] Shared base display scale: ${plazaBaseDisplayScale.toFixed(5)}`);
        }
      }
      if (Number.isFinite(plazaBaseDisplayScale) && plazaBaseDisplayScale > 0) {
        miiRoot.scale.multiplyScalar(plazaBaseDisplayScale);
        miiRoot.updateMatrixWorld(true);
      }
    } catch (e) {
      console.warn('[MiiPlaza] base display-size scaling failed:', e);
    }

    // Apply each Mii's own native height/build bone scaling AFTER the shared base
    // scale. This preserves real short/tall and slim/broad body differences.
    // Mii root to a fixed height: that would erase the user's body-size settings.
    try {
      if (built?.boneScaler && built?.bodyScale) {
        built.boneScaler.apply(built.bodyScale, { x: 1, y: 1, z: 1 });
      }
    } catch (e) {
      console.warn('[MiiPlaza] body-scale application failed:', e);
    }

    // Normalize only the Mii head model. The body/root keeps its native height and
    // build; scaling headModel also keeps attached hair and head accessories aligned.
    try {
      const headModel = built?.headModel;
      if (headModel) {
        if (typeof mc.Dp === 'function' && built?.miiGroup && built?.bodyModel) {
          const bodyName = typeof mc.getDefaultBodyModelName === 'function'
            ? mc.getDefaultBodyModelName()
            : 'wiiu';
          mc.Dp(built.miiGroup, bodyName, built.bodyModel, headModel);
        }
        miiRoot.updateMatrixWorld(true);
        headModel.updateMatrixWorld(true);
        const headGeometry = headModel.getObjectByName?.('miiHead') || headModel;
        const headBounds = new THREE.Box3().setFromObject(headGeometry);
        const headSize = new THREE.Vector3();
        headBounds.getSize(headSize);
        const headMetric = Math.max(headSize.x, headSize.y, headSize.z);
        if (Number.isFinite(headMetric) && headMetric > 0.001) {
          if (!Number.isFinite(plazaHeadReferenceSize) || plazaHeadReferenceSize <= 0) {
            plazaHeadReferenceSize = headMetric;
            console.log(`[MiiPlaza] Reference head size: ${headMetric.toFixed(4)}`);
          }
          const headScale = plazaHeadReferenceSize / headMetric;
          if (Number.isFinite(headScale) && headScale >= 0.5 && headScale <= 2) {
            headModel.scale.multiplyScalar(headScale);
            headModel.updateMatrixWorld(true);
          } else {
            console.warn('[MiiPlaza] Skipped unusual head-size ratio:', headScale);
          }
        }
      }
    } catch (e) {
      console.warn('[MiiPlaza] head-size normalization failed:', e);
    }

    wrapper.add(miiRoot);

    // Ground the Mii using the actual skinned vertices after normalization.
    try {
      const lowestY = measureLowestSkinnedY(THREE, wrapper);
      if (Number.isFinite(lowestY) && Math.abs(lowestY) < 3) {
        miiRoot.position.y -= lowestY;
      }
    } catch (e) {
      console.warn('[MiiPlaza] skinned grounding failed, using bounding box:', e);
    }

    const skelMap = mapBodySkeletonBones(THREE, built?.bodyModel || miiRoot);

    // Head bone (found by name, same as the repo's Dp()) and its rest rotation = "looking straight"
    const bodyRootNode = built?.bodyModel || miiRoot;
    if (!headBone && bodyRootNode.getObjectByName) {
      headBone = bodyRootNode.getObjectByName('head') || bodyRootNode.getObjectByName('Head') || null;
    }
    if (headBone && !headBind) headBind = headBone.quaternion.clone();

    const sp = getShadowParts(THREE, shadowTex);
    const shadow = new THREE.Mesh(sp.geo, sp.mat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.012;
    wrapper.add(shadow);

    const maskMeshes = collectFaceMaskMeshes(built?.headModel || miiRoot, idx);

    return {
      wrapper,
      miiRoot,
      maskMeshes,
      built,
      mii: miiObj,
      entry,
      skelMap,
      animController,
      walkAction,
      walkProc,
      walkBase,
      idleActions,
      idleBag: [],
      grabActions,
      shadow,
      allActions,
      staticActions: staticActionsOut,
      standActions: standActionsOut,
      actionKeys,
      headBone,
      headBind,
      styleKey: actorStyleKey,
      badHeadFrames: 0,
      canBlink: !!(plazaRuntime.blinking && built && built.charModel && typeof built.charModel.setExpression === 'function' &&
        built.charModel.maskTextures && built.charModel.maskTextures[0] && built.charModel.maskTextures[BLINK_EXPRESSION]),
      blinkTimer: BLINK_MIN_GAP + Math.random() * (BLINK_MAX_GAP - BLINK_MIN_GAP),
      blinkClosed: false,
      blinkAgain: false,
      currentAction: null,
      miiDisplayName: miiDisplayName || `Mii ${idx + 1}`,
      bodyModelName: actorBodyModelName || (typeof mc.getDefaultBodyModelName === 'function' ? mc.getDefaultBodyModelName() : 'wiiu'),
      lodResourceType: actorLodResourceType == null ? 2 : actorLodResourceType
    };
  }

  const FAVORITE_COLORS = [
    ['Red', '#d21e00'], ['Orange', '#ff6e19'], ['Yellow', '#ffd820'], ['Lime', '#78d220'],
    ['Green', '#007830'], ['Blue', '#0a38a8'], ['Sky Blue', '#3caade'], ['Pink', '#f55a7d'],
    ['Purple', '#7328ad'], ['Brown', '#483818'], ['White', '#e0e0e0'], ['Black', '#181814']
  ];

  // Collects whatever info exists for a Mii and returns rows of { label, value, color? }.
  // Rows with no data are simply skipped, so this works with whatever the Mii object exposes.
  function collectMiiInfo(actor) {
    const sources = [
      actor.mii, actor.entry, actor.entry?.additionalInfo, actor.entry?.meta,
      actor.entry?.extra, actor.built?.mii
    ].filter((x) => x && typeof x === 'object');

    const pick = (...keys) => {
      for (const src of sources) {
        for (const k of keys) {
          let v;
          try { v = src[k]; } catch (_) { continue; }
          if (v === undefined || v === null || v === '' || typeof v === 'function' || typeof v === 'object') continue;
          return v;
        }
      }
      return undefined;
    };
    const cleanStr = (v) => (typeof v === 'string' ? v.replace(/\0/g, '').trim() : v);

    const rows = [];

    const creator = cleanStr(pick('creatorName', 'creator', 'author'));
    if (creator) rows.push({ label: 'Creator', value: String(creator) });

    const gender = pick('gender');
    if (gender !== undefined) {
      const g = String(gender).toLowerCase();
      rows.push({ label: 'Style', value: g === '1' || g === 'female' ? 'Female' : 'Male' });
    }

    const month = Number(pick('birthMonth', 'birth_month'));
    const day = Number(pick('birthDay', 'birth_day'));
    if (month >= 1 && month <= 12) {
      const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      rows.push({ label: 'Birthday', value: day >= 1 ? `${names[month - 1]} ${day}` : names[month - 1] });
    }

    const fav = pick('favoriteColor', 'favColor');
    if (fav !== undefined && Number.isInteger(Number(fav)) && FAVORITE_COLORS[Number(fav)]) {
      const [cname, hex] = FAVORITE_COLORS[Number(fav)];
      rows.push({ label: 'Favorite Color', value: cname, color: hex });
    }

    const height = pick('height');
    if (height !== undefined && !isNaN(Number(height))) rows.push({ label: 'Height', value: String(height) });
    const build = pick('build', 'weight');
    if (build !== undefined && !isNaN(Number(build))) rows.push({ label: 'Build', value: String(build) });

    const personality = pick('personality');
    if (typeof personality === 'string' && personality) rows.push({ label: 'Personality', value: personality });

    const isFav = pick('favorite');
    if (isFav === true || isFav === 1 || isFav === '1') rows.push({ label: 'Favorite', value: '\u2665' });

    return rows;
  }

  function isInMiiEditorScreen() {
    const href = (window.location.pathname + window.location.hash + window.location.search).toLowerCase();
    if (href.includes('editor') || href.includes('edit')) return true;

    const saveCandidates = document.querySelectorAll('button, [role="button"], a');
    for (const el of saveCandidates) {
      if (el.offsetParent === null) continue;
      const txt = (el.textContent || '').trim();
      const title = (el.getAttribute('title') || el.getAttribute('aria-label') || '').trim();
      if (
        txt === 'Save' ||
        title === 'Save' ||
        txt === 'Long-Sleeve' ||
        txt === 'Face' ||
        txt === 'Eyebrows' ||
        txt === 'Mouth'
      ) {
        return true;
      }
    }

    const editorCanvases = document.querySelectorAll('canvas');
    for (const c of editorCanvases) {
      if (c.closest('#mii-plaza-overlay')) continue;
      if (c.offsetParent !== null && c.clientWidth > 200 && c.clientHeight > 200) {
        return true;
      }
    }

    return false;
  }

  class MiiPlazaController {
    constructor() {
      this.overlay = null;
      this.host = null;
      this.launchBtn = null;
      this.renderer = null;
      this.scene = null;
      this.camera = null;
      this.actors = [];
      this.rafId = null;
      this.sfx = new PlazaSfx();
      this.isOpen = false;
      this.showNames = true;
      this.camAngle = CAM_DEFAULT.angle;
      this.camPitch = CAM_DEFAULT.pitch;
      this.camDist = CAM_DEFAULT.dist;
      this.camDistTarget = CAM_DEFAULT.dist;
      this.panVel = { x: 0, z: 0 };
      this.orbitVel = { a: 0, p: 0 };
      this._lastMoveT = 0;
      this.gfx = loadPlazaSettings();
      plazaRuntime.blinking = this.gfx.blinking !== false;
      this.showNames = this.gfx.showNames !== false;   // Names / Sound buttons are remembered
      this.sfx.muted = this.gfx.soundOn === false;
      this.followActor = null;
      this.miiRecords = [];
      this.spawningSession = null;
      this.shadowRT = null;
      this.reflRT = null;
      this.camResetting = false;
      this.pointer = { x: 0, y: 0 };
      this.heldActor = null;
      this.grabCandidate = null;
      this.camTarget = { x: 0, z: 0 };
      this.THREE = null;
      this.dragButton = null; // 0 = left (pan), 2 = right (orbit)
      this.dragMoved = false;
      this.downPos = { x: 0, y: 0 };
      this.lastMouse = { x: 0, y: 0 };
      this.selectedActor = null;
      this.visTimer = null;
    }

    updateButtonVisibility() {
      if (!this.launchBtn) return;
      if (this.isOpen || isInMiiEditorScreen()) {
        this.launchBtn.style.display = 'none';
      } else {
        this.launchBtn.style.display = 'flex';
      }
    }

    mountUI() {
      injectStyles();
      if (document.getElementById('mii-plaza-launch-btn')) return;

      const btn = document.createElement('button');
      btn.id = 'mii-plaza-launch-btn';
      btn.innerHTML = '<span>Mii Plaza</span>';
      btn.title = 'Open Wii Mii Channel Plaza';
      btn.addEventListener('click', () => this.open());
      this.launchBtn = btn;

      const overlay = document.createElement('div');
      overlay.id = 'mii-plaza-overlay';
      overlay.innerHTML = `
        <div id="mii-plaza-canvas-host"></div>
        <div id="mii-plaza-info" class="wii-info-card">
          <div class="wii-info-head">
            <span id="mii-plaza-info-name" class="wii-info-name"></span>
            <div id="mii-plaza-info-close" class="wii-info-close" role="button" tabindex="0" aria-label="Close" title="Close"></div>
          </div>
          <div id="mii-plaza-info-rows"></div>
        </div>
        <div class="wii-hud-top">
          <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-start;">
            <div class="wii-pill">
              <span>Mii Plaza</span>
              <span id="mii-plaza-count" class="wii-pill-status" style="opacity:0.75;font-size:12px;">0 Miis</span>
            </div>
            <button id="mii-plaza-create-btn" class="wii-action-btn" style="padding:4px 12px;font-size:12px;" title="Create a new Mii in the editor">+ Create Mii</button>
          </div>
          <div class="wii-hud-right">
          <div class="wii-pill" style="gap:8px;">
            <button id="mii-plaza-names-btn" class="wii-action-btn" style="padding:4px 12px;font-size:12px;">Names: ON</button>
            <button id="mii-plaza-mute-btn" class="wii-action-btn" style="padding:4px 12px;font-size:12px;">Sound: ON</button>
            <button id="mii-plaza-close-btn" class="wii-action-btn" style="padding:4px 14px;font-size:12px;border-color:#f87171;color:#b91c1c;">Back to List</button>
          </div>
          <div class="wii-pill wii-gfx">
            <label title="How many Miis appear in the plaza">Max Miis
              <input id="mii-plaza-max-input" type="number" min="1" max="500" step="1" value="100">
            </label>
            <button id="mii-plaza-settings-btn" class="wii-action-btn" style="padding:4px 12px;font-size:12px;" title="Graphics and themes">Settings</button>
          </div>
          </div>
        </div>
        <div class="wii-hud-bottom">
          <button id="mii-plaza-camreset-btn" class="wii-action-btn" title="Reset camera (R)">Reset Camera</button>
          <button id="mii-plaza-whistle-btn" class="wii-action-btn">Whistle (Gather Miis)</button>
          <button id="mii-plaza-scatter-btn" class="wii-action-btn">Scatter &amp; Walk</button>
          <button id="mii-plaza-wave-btn" class="wii-action-btn">Everyone Animate!</button>
        </div>
        <div class="wii-hud-bottom-left">
          <button id="mii-plaza-uitoggle-btn" class="wii-action-btn" title="Press H to hide or show the UI">Hide UI (press H to toggle)</button>
        </div>
        <div id="mii-plaza-fps" class="wii-fps" style="display:none"></div>
        <div id="mii-plaza-toast" class="wii-toast">UI hidden &middot; press H to bring it back</div>
        <div id="mii-plaza-style-modal" class="wii-settings-modal">
          <div class="wii-settings-card" style="height:auto;min-height:0;width:min(320px,calc(100% - 32px));" role="dialog" aria-label="Choose style">
            <div class="wii-settings-head">Create Mii</div>
            <div style="display:flex;gap:10px;margin-top:8px;">
              <button id="mii-plaza-style-male" class="wii-action-btn" style="flex:1;">Male</button>
              <button id="mii-plaza-style-female" class="wii-action-btn" style="flex:1;">Female</button>
            </div>
            <button id="mii-plaza-style-cancel" class="wii-action-btn" style="margin-top:10px;width:100%;">Cancel</button>
          </div>
        </div>
        <div id="mii-plaza-settings" class="wii-settings-modal">
          <div class="wii-settings-card" role="dialog" aria-label="Settings">
            <div class="wii-settings-head">Settings</div>
            <div id="mii-plaza-settings-close" class="wii-info-close" role="button" tabindex="0" aria-label="Close" title="Close"></div>
            <div class="wii-tabs" role="tablist">
              <button class="wii-tab active" data-tab="graphics" role="tab">Graphics</button>
              <button class="wii-tab" data-tab="interface" role="tab">Interface</button>
              <button class="wii-tab" data-tab="themes" role="tab">Themes</button>
            </div>
            <div class="wii-tab-panel active" data-panel="graphics">
              <label class="wii-setting-row" title="Off = no shadows at all. Blob = a round blob under each Mii. Numbers = real shadow maps (higher = sharper shadows, slower)">Shadows
                <select id="mii-plaza-shadow-select">
                  <option value="-1">Off</option>
                  <option value="0">Blob</option>
                  <option value="512">512</option>
                  <option value="1024">1024</option>
                  <option value="2048">2048</option>
                  <option value="4096">4096</option>
                </select>
              </label>
              <label class="wii-setting-row" title="How shadow edges are sampled: Linear is smooth, Point is blocky">Shadow Filtering
                <select id="mii-plaza-shadowfilter-select">
                  <option value="linear">Linear</option>
                  <option value="point">Point</option>
                </select>
              </label>
              <label class="wii-setting-row" title="Faint mirror reflections of the Miis on the floor">Reflections
                <select id="mii-plaza-refl-select">
                  <option value="off">Off</option>
                  <option value="low">Low</option>
                  <option value="high">High</option>
                </select>
              </label>
              <div id="mii-plaza-reflfade-row" class="wii-setting-row" title="Reflections fade out with height above the floor (strong at the feet, gone higher up), like the Wii U plaza">
                <label class="wii-check"><input type="checkbox" id="mii-plaza-reflfade-check"> Fade reflections with distance</label>
              </div>
              <div class="wii-setting-row" title="Render the 3D view below or above the normal resolution (100% = normal)">
                <span>3D Resolution</span>
                <span class="wii-res-scale">
                  <input type="range" id="mii-plaza-resscale" min="25" max="200" step="5" value="100" aria-label="3D resolution scale">
                  <output id="mii-plaza-resscale-val">100%</output>
                </span>
              </div>
              <div class="wii-setting-row" title="Render at an exact pixel size instead of using the scaler">
                <label class="wii-check"><input type="checkbox" id="mii-plaza-customres-check"> Custom resolution</label>
                <span class="wii-res-inputs">
                  <input type="text" inputmode="numeric" maxlength="5" id="mii-plaza-customres-w" value="1280" aria-label="Custom width" autocomplete="off">
                  <span>x</span>
                  <input type="text" inputmode="numeric" maxlength="5" id="mii-plaza-customres-h" value="720" aria-label="Custom height" autocomplete="off">
                </span>
              </div>
              <div class="wii-setting-row" title="Lets Max Miis go up to 3000 instead of 500 (like the Wii U plaza)">
                <label class="wii-check"><input type="checkbox" id="mii-plaza-highlimit-check"> Raise Mii limit to 3000</label>
              </div>
              <div id="mii-plaza-highlimit-warn" class="wii-limit-warn hidden">
                Warning: thousands of Miis use a lot of memory and can make the plaza very slow, freeze it, or crash the app. Loading takes a long time. Turn Shadows and Reflections down or off, and raise Max Miis slowly.
              </div>
              <label class="wii-setting-row" title="Smooths jagged edges. Changing it restarts the plaza.">Anti-aliasing
                <select id="mii-plaza-aa-select">
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </label>
              <label class="wii-setting-row" title="Off: Miis stop blinking and the blink faces are not loaded (turning blinking off unloads them right away, turning it back on restarts the plaza)">Blinking
                <select id="mii-plaza-blink-select">
                  <option value="on">On</option>
                  <option value="off">Off</option>
                </select>
              </label>
              <div class="wii-setting-row" title="Caps how many frames per second the plaza draws. All the way left = Unlimited (as fast as your screen allows), otherwise 1 to 240. Arrow keys change it by 1.">
                <span>Max framerate</span>
                <span class="wii-res-scale wii-fps-slider">
                  <input type="range" id="mii-plaza-maxfps" min="0" max="240" step="1" value="0" aria-label="Max framerate">
                  <output id="mii-plaza-maxfps-val">Unlimited</output>
                </span>
              </div>
              <div class="wii-setting-row" title="Shows the current frames per second at the top of the screen">
                <label class="wii-check"><input type="checkbox" id="mii-plaza-showfps-check"> Show framerate</label>
              </div>
              <label class="wii-setting-row" title="How Miis appear when they load into the plaza">Pop-in animation
                <select id="mii-plaza-popin-select">
                  <option value="none">None</option>
                  <option value="fade">Fade in</option>
                  <option value="pop">Pop up</option>
                </select>
              </label>
              <div class="wii-setting-row" title="Automatically uses lower-detail Mii resources farther from the camera. Your Mii Creator resource setting remains the maximum quality.">
                <label class="wii-check"><input type="checkbox" id="mii-plaza-lod-check"> Mii LOD</label>
              </div>
              <div class="wii-setting-row" title="How far away Miis must be before switching to lower-detail resources. Higher values keep detail farther away.">
                <span>LOD distance</span>
                <span class="wii-res-scale">
                  <input type="range" id="mii-plaza-lod-distance" min="50" max="200" step="5" value="100" aria-label="LOD distance">
                  <output id="mii-plaza-lod-distance-val">100%</output>
                </span>
              </div>
              <label class="wii-setting-row" title="Which image files texture-based themes load (it falls back to the other format if a file is missing)">Theme textures
                <select id="mii-plaza-texfmt-select">
                  <option value="svg">SVG</option>
                  <option value="png">PNG</option>
                </select>
              </label>
              <div id="mii-plaza-shimmer-row" class="wii-setting-row hidden" title="Slow scrolling, shimmering light across the floor (WaraWara theme only)">
                <label class="wii-check"><input type="checkbox" id="mii-plaza-shimmer-check"> Floor shimmer (WaraWara)</label>
              </div>
              <label id="mii-plaza-shimmerstyle-row" class="wii-setting-row hidden" title="Soft: smooth drifting light. Sharp: hard square-by-square sparkle.">Shimmer style
                <select id="mii-plaza-shimmerstyle-select">
                  <option value="soft">Soft</option>
                  <option value="sharp">Sharp</option>
                </select>
              </label>
            </div>
            <div class="wii-tab-panel" data-panel="interface">
              <div class="wii-setting-row" title="How fast the view turns when you right-drag (100% = the default speed)">
                <span>Orbit sensitivity</span>
                <span class="wii-res-scale">
                  <input type="range" id="mii-plaza-orbitsens" min="25" max="300" step="5" value="100" aria-label="Orbit sensitivity">
                  <output id="mii-plaza-orbitsens-val">100%</output>
                </span>
              </div>
              <label class="wii-setting-row" title="Smooth: the mouse wheel eases the zoom in and out. Steps: every wheel notch jumps straight to the new distance.">Zoom
                <select id="mii-plaza-zoommode-select">
                  <option value="smooth">Smooth</option>
                  <option value="steps">Steps</option>
                </select>
              </label>
              <label class="wii-setting-row" title="Keep the view gliding after you let go of a pan drag, like flicking a phone screen">Pan momentum
                <select id="mii-plaza-panmom-select">
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
              <label class="wii-setting-row" title="Keep the view spinning after you let go of an orbit drag, like flicking a phone screen">Orbit momentum
                <select id="mii-plaza-orbitmom-select">
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
              <label class="wii-setting-row" title="Let go of a Mii while you are still moving the mouse to fling it across the plaza">Throw Miis
                <select id="mii-plaza-throw-select">
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
              <label class="wii-setting-row" title="A clicked Mii tilts its head up and looks at you">Look at viewer when clicked
                <select id="mii-plaza-lookview-select">
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
              <label class="wii-setting-row" title="Zooms in on a clicked Mii and follows it. The Mii lingers for a few seconds, then wanders off with the view following. Dragging the view stops following.">Follow selected Mii
                <select id="mii-plaza-follow-select">
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
              <div class="wii-setting-row" title="Size of the buttons, cards and menus (100% = the default size)">
                <span>UI scale</span>
                <span class="wii-res-scale">
                  <input type="range" id="mii-plaza-uiscale" min="50" max="200" step="5" value="100" aria-label="UI scale">
                  <output id="mii-plaza-uiscale-val">100%</output>
                </span>
              </div>
              <label class="wii-setting-row" title="When the UI is hidden, also hide the small Show UI button. Press H to bring the UI back.">Hide the Show UI button
                <select id="mii-plaza-hidebtn-select">
                  <option value="off">Off</option>
                  <option value="on">On</option>
                </select>
              </label>
            </div>
            <div class="wii-tab-panel" data-panel="themes">
              <div id="mii-plaza-theme-grid" class="wii-theme-grid"></div>
              <div id="mii-plaza-theme-msg" class="wii-theme-msg"></div>
            </div>
          </div>
        </div>
      `;

      document.documentElement.appendChild(btn);
      document.documentElement.appendChild(overlay);
      this.overlay = overlay;
      this.host = overlay.querySelector('#mii-plaza-canvas-host');

      // Debounced: the editor check queries the DOM, so never run it on every mutation.
      let visPending = false;
      const scheduleVis = () => {
        if (visPending || this.isOpen) return;
        visPending = true;
        setTimeout(() => {
          visPending = false;
          this.updateButtonVisibility();
        }, 200);
      };
      const keepAlive = new MutationObserver(() => {
        if (!btn.isConnected) document.documentElement.appendChild(btn);
        if (!overlay.isConnected) document.documentElement.appendChild(overlay);
        scheduleVis();
      });
      keepAlive.observe(document.documentElement, { childList: true, subtree: true });
      window.addEventListener('hashchange', scheduleVis);
      window.addEventListener('popstate', scheduleVis);
      this.visTimer = setInterval(scheduleVis, 1500); // safety net for changes with no DOM mutation
      this.updateButtonVisibility();

      overlay.addEventListener('contextmenu', (e) => e.preventDefault());
      const closeEl = overlay.querySelector('#mii-plaza-info-close');
      closeEl.addEventListener('click', (e) => {
        e.stopPropagation();
        this.hideInfo();
      });
      closeEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.hideInfo();
        }
      });
      overlay.querySelector('#mii-plaza-close-btn').addEventListener('click', () => this.close());
      overlay.querySelector('#mii-plaza-camreset-btn').addEventListener('click', () => this.resetCamera());
      overlay.querySelector('#mii-plaza-uitoggle-btn').addEventListener('click', (e) => {
        this.toggleUI();
        e.currentTarget.blur(); // so Space/Enter doesn't re-trigger it
      });
      overlay.querySelector('#mii-plaza-whistle-btn').addEventListener('click', () => this.gatherMiis());
      const createBtn = overlay.querySelector('#mii-plaza-create-btn');
      if (createBtn) createBtn.addEventListener('click', () => this.createMii());
      const styleModal = overlay.querySelector('#mii-plaza-style-modal');
      if (styleModal) {
        const closeStyle = () => styleModal.classList.remove('active');
        const maleBtn = overlay.querySelector('#mii-plaza-style-male');
        const femaleBtn = overlay.querySelector('#mii-plaza-style-female');
        const cancelBtn = overlay.querySelector('#mii-plaza-style-cancel');
        if (maleBtn) maleBtn.addEventListener('click', () => { closeStyle(); this._openEditor(null, null, 0); });
        if (femaleBtn) femaleBtn.addEventListener('click', () => { closeStyle(); this._openEditor(null, null, 1); });
        if (cancelBtn) cancelBtn.addEventListener('click', closeStyle);
        styleModal.addEventListener('click', (e) => { if (e.target === styleModal) closeStyle(); });
      }
      overlay.querySelector('#mii-plaza-scatter-btn').addEventListener('click', () => this.scatterMiis());
      overlay.querySelector('#mii-plaza-wave-btn').addEventListener('click', () => this.triggerGroupAnimation());

      const namesBtn = overlay.querySelector('#mii-plaza-names-btn');
      namesBtn.textContent = `Names: ${this.showNames ? 'ON' : 'OFF'}`;
      namesBtn.addEventListener('click', () => {
        this.showNames = !this.showNames;
        this.gfx.showNames = this.showNames;
        savePlazaSettings(this.gfx);
        namesBtn.textContent = `Names: ${this.showNames ? 'ON' : 'OFF'}`;
        this.actors.forEach((a) => {
          a._labelShown = undefined;
          if (a.labelEl) a.labelEl.style.display = this.showNames ? 'block' : 'none';
        });
      });

      const muteBtn = overlay.querySelector('#mii-plaza-mute-btn');
      muteBtn.textContent = `Sound: ${this.sfx.muted ? 'OFF' : 'ON'}`;
      muteBtn.addEventListener('click', () => {
        this.sfx.muted = !this.sfx.muted;
        this.gfx.soundOn = !this.sfx.muted;
        savePlazaSettings(this.gfx);
        muteBtn.textContent = `Sound: ${this.sfx.muted ? 'OFF' : 'ON'}`;
      });

      // Graphics panel
      const maxInput = overlay.querySelector('#mii-plaza-max-input');
      const reflSel = overlay.querySelector('#mii-plaza-refl-select');
      const shadowSel = overlay.querySelector('#mii-plaza-shadow-select');
      maxInput.max = String(maxMiisLimit(this.gfx));
      maxInput.value = String(this.gfx.maxMiis);
      reflSel.value = this.gfx.reflections;
      const reflFadeChk = overlay.querySelector('#mii-plaza-reflfade-check');
      reflFadeChk.checked = this.gfx.reflFade;
      reflFadeChk.disabled = this.gfx.reflections === 'off';
      reflFadeChk.addEventListener('change', () => this.setReflFade(reflFadeChk.checked));
      shadowSel.value = String(this.gfx.shadows);
      const applyMax = () => {
        let v = Math.round(Number(maxInput.value));
        if (!Number.isFinite(v)) v = this.gfx.maxMiis;
        v = Math.max(1, Math.min(maxMiisLimit(this.gfx), v));
        maxInput.value = String(v);
        this.setMaxMiis(v);
      };
      maxInput.addEventListener('change', applyMax);
      maxInput.addEventListener('keydown', (e) => {
        e.stopPropagation(); // typing must not trigger plaza shortcuts
        if (e.key === 'Enter') {
          applyMax();
          maxInput.blur();
        }
      });
      const limitChk = overlay.querySelector('#mii-plaza-highlimit-check');
      const limitWarn = overlay.querySelector('#mii-plaza-highlimit-warn');
      limitChk.checked = !!this.gfx.highLimit;
      limitWarn.classList.toggle('hidden', !this.gfx.highLimit);
      limitChk.addEventListener('change', () => {
        if (limitChk.checked) {
          const ok = window.confirm(
            'Raise the Mii limit to 3000?\n\nThousands of Miis use a lot of memory and can make the plaza very slow, freeze it, or crash the app. Raise Max Miis slowly, and turn Shadows and Reflections down or off.'
          );
          if (!ok) { limitChk.checked = false; return; }
        }
        this.setHighLimit(limitChk.checked);
        limitWarn.classList.toggle('hidden', !limitChk.checked);
        maxInput.max = String(maxMiisLimit(this.gfx));
        maxInput.value = String(this.gfx.maxMiis);
      });
      reflSel.addEventListener('change', () => this.setReflections(reflSel.value));
      shadowSel.addEventListener('change', () => this.setShadowRes(Number(shadowSel.value)));

      const sfSel = overlay.querySelector('#mii-plaza-shadowfilter-select');
      sfSel.value = this.gfx.shadowFilter;
      sfSel.addEventListener('change', () => this.setShadowFilter(sfSel.value));

      const aaSel = overlay.querySelector('#mii-plaza-aa-select');
      aaSel.value = this.gfx.antialias ? 'on' : 'off';
      aaSel.addEventListener('change', () => this.setAntialias(aaSel.value === 'on'));
      const blinkSel = overlay.querySelector('#mii-plaza-blink-select');
      blinkSel.value = this.gfx.blinking ? 'on' : 'off';
      blinkSel.addEventListener('change', () => this.setBlinking(blinkSel.value === 'on'));
      const lodCheck = overlay.querySelector('#mii-plaza-lod-check');
      const lodDistance = overlay.querySelector('#mii-plaza-lod-distance');
      const lodDistanceVal = overlay.querySelector('#mii-plaza-lod-distance-val');
      lodCheck.checked = this.gfx.lodEnabled !== false;
      lodDistance.value = String(this.gfx.lodDistance || 100);
      lodDistanceVal.textContent = `${lodDistance.value}%`;
      lodDistance.disabled = !lodCheck.checked;
      lodCheck.addEventListener('change', () => {
        this.gfx.lodEnabled = lodCheck.checked;
        lodDistance.disabled = !lodCheck.checked;
        savePlazaSettings(this.gfx);
        if (!lodCheck.checked) this.forceMaximumLodForAll();
        else this.refreshLodTargets();
      });
      lodDistance.addEventListener('input', () => {
        this.gfx.lodDistance = Math.max(50, Math.min(200, Number(lodDistance.value) || 100));
        lodDistanceVal.textContent = `${this.gfx.lodDistance}%`;
        savePlazaSettings(this.gfx);
        this.refreshLodTargets();
      });
      const fpsEl = overlay.querySelector('#mii-plaza-maxfps');
      const fpsVal = overlay.querySelector('#mii-plaza-maxfps-val');
      const fpsLabel = (v) => (v > 0 ? v + ' FPS' : 'Unlimited');
      fpsEl.value = String(this.gfx.maxFps);
      fpsVal.textContent = fpsLabel(this.gfx.maxFps);
      fpsEl.addEventListener('input', () => {
        fpsVal.textContent = fpsLabel(Number(fpsEl.value)); // takes effect straight away while dragging
        this.setMaxFps(Number(fpsEl.value));
      });
      const showFpsChk = overlay.querySelector('#mii-plaza-showfps-check');
      showFpsChk.checked = !!this.gfx.showFps;
      showFpsChk.addEventListener('change', () => this.setShowFps(showFpsChk.checked));
      this.applyFpsDisplay();
      const popSel = overlay.querySelector('#mii-plaza-popin-select');
      popSel.value = this.gfx.popIn;
      popSel.addEventListener('change', () => this.setPopIn(popSel.value));
      const texSel = overlay.querySelector('#mii-plaza-texfmt-select');
      texSel.value = this.gfx.texFormat;
      texSel.addEventListener('change', () => this.setTexFormat(texSel.value));
      const shimmerChk = overlay.querySelector('#mii-plaza-shimmer-check');
      shimmerChk.checked = this.gfx.shimmer;
      shimmerChk.addEventListener('change', () => this.setShimmer(shimmerChk.checked));
      const shimmerStyleSel = overlay.querySelector('#mii-plaza-shimmerstyle-select');
      shimmerStyleSel.value = this.gfx.shimmerStyle;
      shimmerStyleSel.disabled = !this.gfx.shimmer;
      shimmerStyleSel.addEventListener('change', () => this.setShimmerStyle(shimmerStyleSel.value));

      // 3D resolution: scaler + optional custom WxH
      const scaleEl = overlay.querySelector('#mii-plaza-resscale');
      const scaleVal = overlay.querySelector('#mii-plaza-resscale-val');
      const customChk = overlay.querySelector('#mii-plaza-customres-check');
      const cwEl = overlay.querySelector('#mii-plaza-customres-w');
      const chEl = overlay.querySelector('#mii-plaza-customres-h');
      scaleEl.value = String(this.gfx.resScale);
      scaleVal.textContent = this.gfx.resScale + '%';
      customChk.checked = this.gfx.customResOn;
      cwEl.value = String(this.gfx.customW);
      chEl.value = String(this.gfx.customH);
      const syncResUI = () => {
        const on = customChk.checked;
        cwEl.disabled = !on;
        chEl.disabled = !on;
        scaleEl.parentElement.classList.toggle('disabled', on);
      };
      syncResUI();
      scaleEl.addEventListener('input', () => {
        scaleVal.textContent = scaleEl.value + '%'; // live readout while dragging
      });
      scaleEl.addEventListener('change', () => this.setResScale(Number(scaleEl.value)));
      const applyCustom = () => {
        const clampDim = (el, fallback) => {
          let v = parseInt(String(el.value).replace(/[^0-9]/g, ''), 10);
          if (!Number.isFinite(v)) v = fallback;
          v = Math.max(CUSTOM_RES_MIN, Math.min(CUSTOM_RES_MAX, v));
          el.value = String(v);
          return v;
        };
        this.setCustomRes(customChk.checked, clampDim(cwEl, this.gfx.customW), clampDim(chEl, this.gfx.customH));
      };
      customChk.addEventListener('change', () => { syncResUI(); applyCustom(); });
      for (const el of [cwEl, chEl]) {
        el.addEventListener('input', () => { el.value = el.value.replace(/[^0-9]/g, ''); });
        el.addEventListener('change', applyCustom);
        el.addEventListener('keydown', (e) => {
          e.stopPropagation(); // typing must not trigger plaza shortcuts
          if (e.key === 'Enter') { applyCustom(); el.blur(); }
        });
      }

      // Interface tab
      const orbitEl = overlay.querySelector('#mii-plaza-orbitsens');
      const orbitVal = overlay.querySelector('#mii-plaza-orbitsens-val');
      orbitEl.value = String(this.gfx.orbitSens);
      orbitVal.textContent = this.gfx.orbitSens + '%';
      orbitEl.addEventListener('input', () => {
        orbitVal.textContent = orbitEl.value + '%';
        this.gfx.orbitSens = Number(orbitEl.value); // live, so you can feel it while dragging the slider
      });
      orbitEl.addEventListener('change', () => {
        this.gfx.orbitSens = Number(orbitEl.value);
        savePlazaSettings(this.gfx);
      });
      const zoomSel = overlay.querySelector('#mii-plaza-zoommode-select');
      zoomSel.value = this.gfx.zoomMode;
      zoomSel.addEventListener('change', () => {
        this.gfx.zoomMode = zoomSel.value === 'steps' ? 'steps' : 'smooth';
        savePlazaSettings(this.gfx);
        this.camDistTarget = this.camDist;
      });
      const bindOnOff = (selector, key) => {
        const el = overlay.querySelector(selector);
        el.value = this.gfx[key] ? 'on' : 'off';
        el.addEventListener('change', () => {
          this.gfx[key] = el.value === 'on';
          savePlazaSettings(this.gfx);
          this.applyInterfaceSettings();
        });
      };
      bindOnOff('#mii-plaza-panmom-select', 'panMomentum');
      bindOnOff('#mii-plaza-orbitmom-select', 'orbitMomentum');
      bindOnOff('#mii-plaza-throw-select', 'throwMiis');
      bindOnOff('#mii-plaza-hidebtn-select', 'hideToggleBtn');
      bindOnOff('#mii-plaza-lookview-select', 'lookAtViewer');
      bindOnOff('#mii-plaza-follow-select', 'followMii');
      const uiScaleEl = overlay.querySelector('#mii-plaza-uiscale');
      const uiScaleVal = overlay.querySelector('#mii-plaza-uiscale-val');
      uiScaleEl.value = String(this.gfx.uiScale);
      uiScaleVal.textContent = this.gfx.uiScale + '%';
      uiScaleEl.addEventListener('input', () => {
        uiScaleVal.textContent = uiScaleEl.value + '%'; // readout only: the menu itself rescales on release
      });
      uiScaleEl.addEventListener('change', () => {
        this.gfx.uiScale = Number(uiScaleEl.value);
        savePlazaSettings(this.gfx);
        this.applyInterfaceSettings();
      });
      this.applyInterfaceSettings();

      // Settings popup
      const modal = overlay.querySelector('#mii-plaza-settings');
      overlay.querySelector('#mii-plaza-settings-btn').addEventListener('click', () => this.openSettings());
      const sClose = overlay.querySelector('#mii-plaza-settings-close');
      sClose.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeSettings();
      });
      sClose.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.closeSettings();
        }
      });
      modal.addEventListener('click', (e) => {
        if (e.target === modal) this.closeSettings(); // click on the dimmed backdrop
      });
      modal.querySelectorAll('.wii-tab').forEach((tab) => {
        tab.addEventListener('click', () => this.showSettingsTab(tab.dataset.tab));
      });

      const grid = overlay.querySelector('#mii-plaza-theme-grid');
      for (const theme of PLAZA_THEMES) {
        const card = document.createElement('button');
        card.className = 'wii-theme-card';
        card.dataset.theme = theme.id;
        const swatch = document.createElement('span');
        swatch.className = 'wii-theme-swatch' + (theme.builtin ? ' basic' : '');
        if (!theme.builtin) swatch.style.backgroundImage = `url("${theme.floor}")`;
        const name = document.createElement('span');
        name.className = 'wii-theme-name';
        name.textContent = theme.name;
        const sub = document.createElement('span');
        sub.className = 'wii-theme-sub';
        card.append(swatch, name, sub);
        card.addEventListener('click', async () => {
          this.gfx.theme = theme.id;
          savePlazaSettings(this.gfx);
          this.refreshThemeCards();
          this.setThemeStatus(theme.builtin ? '' : 'Loading...');
          if (await this.applyTheme(theme.id)) this.setThemeStatus(this._themeNote || '');
        });
        grid.appendChild(card);
      }
      this.refreshThemeCards();
    }

    // ---- Settings popup + themes -------------------------------------------------------------

    isSettingsOpen() {
      const m = this.overlay && this.overlay.querySelector('#mii-plaza-settings');
      return !!(m && m.classList.contains('active'));
    }

    openSettings() {
      const m = this.overlay.querySelector('#mii-plaza-settings');
      m.classList.add('active');
      this.refreshThemeCards();
      this.probeThemeSlots();
    }

    closeSettings() {
      const m = this.overlay && this.overlay.querySelector('#mii-plaza-settings');
      if (m) m.classList.remove('active');
    }

    showSettingsTab(name) {
      const m = this.overlay.querySelector('#mii-plaza-settings');
      m.querySelectorAll('.wii-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
      m.querySelectorAll('.wii-tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === name));
    }

    refreshThemeCards() {
      if (!this.overlay) return;
      this.overlay.querySelectorAll('.wii-theme-card').forEach((c) => {
        c.classList.toggle('active', c.dataset.theme === this.gfx.theme);
      });
      // the shimmer option only exists while a theme that supports it is selected
      const cur = PLAZA_THEMES.find((t) => t.id === this.gfx.theme);
      const row = this.overlay.querySelector('#mii-plaza-shimmer-row');
      if (row) row.classList.toggle('hidden', !(cur && cur.shimmer));
      const styleRow = this.overlay.querySelector('#mii-plaza-shimmerstyle-row');
      if (styleRow) styleRow.classList.toggle('hidden', !(cur && cur.shimmer));
    }

    setThemeStatus(msg) {
      const el = this.overlay && this.overlay.querySelector('#mii-plaza-theme-msg');
      if (el) el.textContent = msg || '';
    }

    // File names to try for a theme image: the chosen format first, then the other one.
    themeUrlCandidates(url, alt) {
      const fmt = this.gfx.texFormat === 'png' ? 'png' : 'svg';
      const other = fmt === 'svg' ? 'png' : 'svg';
      const swap = (u, f) => u.replace(/\.(svg|png)$/i, '.' + f);
      const out = [];
      for (const u of [url, alt]) {
        if (!u) continue;
        out.push(swap(u, fmt), swap(u, other));
      }
      return Array.from(new Set(out));
    }

    async loadFirstTexture(urls) {
      let lastErr = null;
      for (const u of urls) {
        try {
          return { tex: await this.loadTextureAsync(u), url: u };
        } catch (e) {
          lastErr = e;
        }
      }
      throw lastErr || new Error('no texture candidates');
    }

    loadFirstImage(urls) {
      return new Promise((resolve, reject) => {
        let i = 0;
        const next = () => {
          if (i >= urls.length) { reject(new Error('none found')); return; }
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = next;
          img.src = urls[i++];
        };
        next();
      });
    }

    // Marks theme slots whose floor image doesn't exist yet as "Empty slot"
    probeThemeSlots() {
      for (const theme of PLAZA_THEMES) {
        if (theme.builtin) continue;
        const card = this.overlay.querySelector(`.wii-theme-card[data-theme="${theme.id}"]`);
        if (!card) continue;
        this.loadFirstImage(this.themeUrlCandidates(theme.floor, theme.floorAlt)).then(
          (img) => {
            card.classList.remove('empty');
            card.querySelector('.wii-theme-sub').textContent = '';
            const url = this.buildThemeSwatch(theme, img);
            card.querySelector('.wii-theme-swatch').style.backgroundImage = `url("${url || img.src}")`;
          },
          () => {
            card.classList.add('empty');
            card.querySelector('.wii-theme-sub').textContent = 'Empty slot';
          }
        );
      }
    }

    // Preview for the theme card that matches what the floor will look like (mirrored + colour corrected)
    buildThemeSwatch(theme, img) {
      if (!theme.mirror && !theme.colorCorrect) return null;
      try {
        const T = 96;
        const c = document.createElement('canvas');
        c.width = T * 2;
        c.height = T * 2;
        const g = c.getContext('2d');
        for (let i = 0; i < 2; i++) {
          for (let j = 0; j < 2; j++) {
            g.save();
            g.translate(i * T, j * T);
            if (theme.mirror && i) { g.translate(T, 0); g.scale(-1, 1); }
            if (theme.mirror && j) { g.translate(0, T); g.scale(1, -1); }
            g.drawImage(img, 0, 0, T, T);
            g.restore();
          }
        }
        const cc = theme.colorCorrect;
        if (cc) {
          const id = g.getImageData(0, 0, c.width, c.height);
          const d = id.data;
          for (let k = 0; k < d.length; k += 4) {
            for (let ch = 0; ch < 3; ch++) {
              const v = Math.min(1, Math.max(0, (d[k + ch] / 255) * cc.gain[ch] + cc.bias[ch]));
              d[k + ch] = Math.round(v * 255);
            }
          }
          g.putImageData(id, 0, 0);
        }
        return c.toDataURL('image/png');
      } catch (_) {
        return null;
      }
    }

    loadTextureAsync(url) {
      const THREE = this.THREE;
      return new Promise((resolve, reject) => {
        new THREE.TextureLoader().load(url, resolve, undefined, () => reject(new Error('failed to load ' + url)));
      });
    }

    setPlazaSky(hex) {
      const THREE = this.THREE;
      if (!THREE) return;
      const col = new THREE.Color(hex);
      if (this.scene) {
        if (this.scene.background && this.scene.background.isColor) this.scene.background.copy(col);
        if (this.scene.fog) this.scene.fog.color.copy(col);
      }
      if (this.floorUniforms) this.floorUniforms.uFadeColor.value.copy(col);
    }

    clearThemeAssets() {
      const t = this.themeTex;
      if (t) {
        for (const k of ['floor', 'center', 'normal', 'specular', 'emissive']) if (t[k]) t[k].dispose();
      }
      this.themeTex = null;
      const U = this.floorUniforms;
      if (U) {
        const dummy = this.reflDummy || null;
        U.tNormal.value = dummy;
        U.tSpec.value = dummy;
        U.tEmm.value = dummy;
        U.uHasNormal.value = 0;
        U.uHasSpec.value = 0;
        U.uHasEmm.value = 0;
        U.uLit.value = 0;
        U.uShimmer.value = 0;
      }
      if (this.centerDisc) {
        if (this.plazaEnv) this.plazaEnv.remove(this.centerDisc);
        this.centerDisc.geometry.dispose();
        this.centerDisc.material.dispose();
        this.centerDisc = null;
      }
    }

    // Swaps the floor (and centre circle) between Basic and an image theme.
    // Returns true when the requested theme is showing.
    async applyTheme(id) {
      const THREE = this.THREE;
      if (!THREE || !this.floor || !this.floorUniforms) return false;
      const theme = PLAZA_THEMES.find((t) => t.id === id) || PLAZA_THEMES[0];
      const token = (this._themeToken = (this._themeToken || 0) + 1);
      const session = this.session;
      const mat = this.floor.material;
      const U = this.floorUniforms;
      this._themeNote = '';

      const showBasic = () => {
        this.clearThemeAssets();
        mat.map = this.basicTex;
        U.uFloorCC.value = 0;
        if (this.centerRing) this.centerRing.visible = true;
        this.setPlazaSky(DEFAULT_SKY);
        this.syncShadowOverlay();
        this.refreshThemeCards();
      };
      if (theme.builtin) {
        showBasic();
        return true;
      }

      let floorTex = null;
      let centerTex = null;
      const maps = {};
      const missingMaps = [];
      try {
        const got = await this.loadFirstTexture(this.themeUrlCandidates(theme.floor, theme.floorAlt));
        floorTex = got.tex;
        if (theme.center) {
          try {
            centerTex = (await this.loadFirstTexture(this.themeUrlCandidates(theme.center))).tex;
          } catch (_) {
            console.warn('[MiiPlaza] No centre image for theme', theme.id, '(' + theme.center + ')');
          }
        }
        if (theme.maps) {
          for (const key of ['normal', 'specular', 'emissive']) {
            if (!theme.maps[key]) continue;
            try {
              maps[key] = (await this.loadFirstTexture(this.themeUrlCandidates(theme.maps[key]))).tex;
            } catch (_) {
              missingMaps.push(key);
              console.warn('[MiiPlaza] Missing', key, 'map for theme', theme.id, '(' + theme.maps[key] + ')');
            }
          }
        }
      } catch (e) {
        console.warn('[MiiPlaza] Theme assets missing for', theme.id, e);
        if (token === this._themeToken && this.isOpen && session === this.session && this.floor) {
          showBasic();
          this.gfx.theme = 'basic';
          savePlazaSettings(this.gfx);
          this.refreshThemeCards();
          this.setThemeStatus(`${theme.name} has no files yet (expected ${theme.floor}). Using Basic.`);
        }
        return false;
      }

      if (token !== this._themeToken || !this.isOpen || session !== this.session || !this.floor) {
        floorTex.dispose();
        if (centerTex) centerTex.dispose();
        for (const k of Object.keys(maps)) maps[k].dispose();
        return false;
      }

      const tile = theme.tileSize || 1.96;
      const wrap = theme.mirror && THREE.MirroredRepeatWrapping ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping;
      const reps = (FLOOR_RADIUS * 2) / tile;
      const setupTex = (tex) => {
        tex.wrapS = wrap;
        tex.wrapT = wrap;
        tex.repeat.set(reps, reps);
        if (theme.mirror) {
          // Put the point where four mirrored copies meet exactly under the plaza centre, so the
          // first 2x2 block of tiles is centred on the map and its crossing is the map's centre.
          tex.offset.set(-reps / 2, -reps / 2);
        }
        tex.anisotropy = 8;
      };
      setupTex(floorTex);
      if (THREE.SRGBColorSpace) floorTex.colorSpace = THREE.SRGBColorSpace;
      // normal / specular / emissive maps are data, not colours: left in the default (linear) colour space
      for (const k of Object.keys(maps)) setupTex(maps[k]);

      this.clearThemeAssets();
      this.themeTex = { floor: floorTex, center: centerTex, ...maps };
      mat.map = floorTex;

      const cc = theme.colorCorrect;
      U.uFloorCC.value = cc ? 1 : 0;
      if (cc) {
        U.uFloorGain.value.set(cc.gain[0], cc.gain[1], cc.gain[2]);
        U.uFloorBias.value.set(cc.bias[0], cc.bias[1], cc.bias[2]);
      }

      // lighting
      const dummy = this.reflDummy || null;
      U.tNormal.value = maps.normal || dummy;
      U.tSpec.value = maps.specular || dummy;
      U.tEmm.value = maps.emissive || dummy;
      U.uHasNormal.value = maps.normal ? 1 : 0;
      U.uHasSpec.value = maps.specular ? 1 : 0;
      U.uHasEmm.value = maps.emissive ? 1 : 0;
      const L = theme.lit;
      U.uLit.value = L ? 1 : 0;
      if (L) {
        if (L.ambient !== undefined) U.uAmbient.value = L.ambient;
        if (L.specular !== undefined) U.uSpecStrength.value = L.specular;
        if (L.shininess !== undefined) U.uShininess.value = L.shininess;
        if (L.normalStrength !== undefined) U.uNormalStrength.value = L.normalStrength;
        U.uNormalFlipY.value = L.normalFlipY ? -1 : 1;
        if (L.emissive !== undefined) U.uEmmStrength.value = L.emissive;
        if (L.emissiveColor) U.uEmmColor.value.set(L.emissiveColor[0], L.emissiveColor[1], L.emissiveColor[2]);
        if (L.reflDistort !== undefined) U.uReflDistort.value = L.reflDistort;
      }
      this.applyShimmer();
      this.syncShadowOverlay();
      if (missingMaps.length) {
        this._themeNote = `${theme.name}: missing ${missingMaps.join(', ')} map(s), so that lighting effect is skipped.`;
      }

      if (centerTex) {
        if (THREE.SRGBColorSpace) centerTex.colorSpace = THREE.SRGBColorSpace;
        centerTex.anisotropy = 8;
        const disc = new THREE.Mesh(
          new THREE.CircleGeometry(4.85, 64),
          new THREE.MeshBasicMaterial({ map: centerTex, transparent: true, depthWrite: false })
        );
        disc.rotation.x = -Math.PI / 2;
        disc.position.y = 0.005;
        this.plazaEnv.add(disc);
        this.centerDisc = disc;
      }
      if (this.centerRing) this.centerRing.visible = theme.ring === true;
      this.setPlazaSky(theme.sky !== undefined ? theme.sky : DEFAULT_SKY);
      this.refreshThemeCards();
      return true;
    }

    // ---- Audio: listener + footsteps ----------------------------------------------------------

    updateAudioListener() {
      if (!this.sfx.ctx || !this.camera || !this._lf) return;
      const c = this.camera;
      c.getWorldDirection(this._lf);
      this._lu.set(0, 1, 0).applyQuaternion(c.quaternion);
      this.sfx.setListener(
        c.position.x, c.position.y, c.position.z,
        this._lf.x, this._lf.y, this._lf.z,
        this._lu.x, this._lu.y, this._lu.z
      );
    }

    // Foot bones (left/right), tracked so we can tell when each foot lands.
    findFootBones(a) {
      const root = (a.built && a.built.bodyModel) || a.miiRoot;
      const find = (side) => {
        for (const n of [`ankle_${side}`, `foot_${side}1`, `foot_${side}`]) {
          const o = root.getObjectByName(n);
          if (o) return o;
        }
        let found = null;
        root.traverse((o) => {
          if (found || !o.isBone) return;
          const n = o.name.toLowerCase();
          if ((n.includes('foot') || n.includes('ankle')) && (n.includes('_' + side) || n.endsWith(side === 'l' ? 'left' : 'right'))) {
            found = o;
          }
        });
        return found;
      };
      return [find('l'), find('r')]
        .filter(Boolean)
        .map((bone) => ({ bone, min: Infinity, max: -Infinity, air: false, cool: 0 }));
    }

    // Plays footstep.wav from the Mii's position each time a foot touches down. A foot "lands"
    // when it comes back down to the bottom of its own recent height range, so this works for
    // any walk clip and any body size. Only Miis near the camera are processed.
    updateFootsteps(a, dt) {
      const sfx = this.sfx;
      if (sfx.muted || !sfx.ctx || !sfx.footstepBuffer) return;

      const walking = (a.state === 'walk' || a.state === 'gather') && (a.walkAction ? a.currentAction === a.walkAction : !!a.walkProc && a.walkProc === 'legs');
      if (!walking) {
        if (a._feet) for (const f of a._feet) f.air = false;
        a._lastPhase = undefined;
        return;
      }

      const cam = this.camera.position;
      const wp = a.wrapper.position;
      const dist = Math.hypot(wp.x - cam.x, wp.y + 0.7 - cam.y, wp.z - cam.z);
      if (dist > FOOTSTEP_MAX_DIST) return;

      if (!a._feet) a._feet = this.findFootBones(a);

      if (a._feet.length) {
        for (const f of a._feet) {
          f.cool -= dt;
          const e = f.bone.matrixWorld.elements;
          const y = e[13] - wp.y;
          if (y < f.min) f.min = y;
          if (y > f.max) f.max = y;
          // slowly forget old extremes so one odd clip can't skew the thresholds forever
          const k = Math.min(1, dt * 0.3);
          f.max -= (f.max - y) * k;
          f.min += (y - f.min) * k;
          const range = f.max - f.min;
          if (range < 0.04) continue;
          if (!f.air) {
            if (y > f.min + range * 0.55) f.air = true;
          } else if (y < f.min + range * 0.22) {
            f.air = false;
            if (f.cool <= 0) {
              f.cool = 0.18;
              this.emitStep(e[12], e[13], e[14]);
            }
          }
        }
      } else if (a.walkAction) {
        // no foot bones found: two steps per walk cycle
        const dur = a.walkAction.getClip().duration || 1;
        const phase = Math.floor((a.walkAction.time / dur) * 2);
        if (a._lastPhase !== undefined && phase !== a._lastPhase) this.emitStep(wp.x, wp.y, wp.z);
        a._lastPhase = phase;
      }
    }

    emitStep(x, y, z) {
      if (this._stepsThisFrame >= FOOTSTEP_MAX_PER_FRAME) return;
      this._stepsThisFrame++;
      this.sfx.playFootstep(x, y, z);
    }

    async fetchSavedMiis() {
      try {
        const res = await fetch('/api/library');
        if (res.ok) {
          const data = await res.json();
          const lib = data?.library || data?.miis || data;
          if (Array.isArray(lib)) {
            return lib.filter((v) => v && typeof v === 'object');
          }
          if (lib && typeof lib === 'object') {
            return Object.values(lib).filter((v) => v && typeof v === 'object');
          }
        }
      } catch (e) {
        console.warn('[MiiPlaza] Could not fetch /api/library:', e);
      }
      return [];
    }

    // Idle clips that don't loop smoothly play once; walking, held / dropped Miis and the freak-out clips always loop.
    shouldPlayOnce(actor, action) {
      if (!action) return false;
      if (action === actor.walkAction || action === actor.walkBase) return false;
      if (actor.state === 'held' || actor.state === 'dropping' || actor.state === 'walk' || actor.state === 'gather') return false;
      if (actor.grabActions && actor.grabActions.includes(action)) return false;
      const clip = action.getClip ? action.getClip() : null;
      return !clipLoopsSmoothly(clip);
    }

    // The plain standing idle a Mii settles into after a one-shot clip
    pickStandAction(a) {
      const pick = (list) => (list.length ? list[Math.floor(Math.random() * list.length)] : null);
      const stands = a.standActions ? a.idleActions.filter((x) => a.standActions.has(x)) : [];
      let s = pick(stands);
      if (!s && a.walkBase) s = a.walkBase;
      if (!s) s = pick(a.idleActions.filter((x) => !this.shouldPlayOnce(a, x)));
      return s;
    }

    switchClip(actor, nextAction, timeScale = 1.0) {
      if (!nextAction) return;
      // An AnimationAction is permanently associated with the mixer that created it.
      // Never play an action retained from a previous LOD model/controller.
      const liveMixer = actor && actor.animController && actor.animController.mixer;
      if (!liveMixer || (nextAction._mixer && nextAction._mixer !== liveMixer)) {
        console.warn('[MiiPlaza] Ignoring animation action owned by a stale/different mixer.');
        return;
      }
      if (actor.currentAction === nextAction && nextAction.isRunning()) {
        nextAction.setEffectiveTimeScale(timeScale);
        return;
      }
      if (actor.currentAction && actor.currentAction !== nextAction) {
        actor.currentAction.fadeOut(0.2);
      }
      const once = this.shouldPlayOnce(actor, nextAction);
      nextAction.clampWhenFinished = once;
      nextAction.loop = once ? 2200 : 2201; // THREE.LoopOnce : THREE.LoopRepeat
      nextAction.enabled = true;
      nextAction.setEffectiveTimeScale(timeScale);
      nextAction.setEffectiveWeight(1);
      nextAction.reset().fadeIn(0.2).play();
      actor.currentAction = nextAction;
      actor._playingOnce = once;
      // remember that the pose underneath the procedural walk is playing, so leaving the walk swaps it for an idle
      // exactly once (the old check compared with the "Wait" clip, which is also a normal idle, and made a Mii
      // that picked Wait switch clip every single frame)
      actor._onWalkBase = !!(actor.walkBase && nextAction === actor.walkBase && (actor.state === 'walk' || actor.state === 'gather'));
    }

    async open() {
      if (this.isOpen) return;
      this.isOpen = true;
      this.session = (this.session || 0) + 1;
      const session = this.session;
      this.sfx.ensure(); // unlock audio while we're still inside the click that opened the plaza
      this.updateButtonVisibility();
      this.overlay.classList.add('active');

      const THREE = resolveTHREE();
      const mc = getMC();
      if (!THREE) {
        alert('THREE.js not initialized yet. Wait a second and try again.');
        this.close();
        return;
      }

      this.host.innerHTML = '';
      this.actors = [];

      this.scene = new THREE.Scene();
      this.scene.matrixWorldAutoUpdate = false; // prepareFrame() updates every matrix once per frame instead of once per render pass
      this.scene.background = new THREE.Color(0xe1f3ff);
      this.scene.fog = new THREE.Fog(0xe1f3ff, 65, 160);

      const w = this.host.clientWidth || window.innerWidth;
      const h = this.host.clientHeight || window.innerHeight;
      this.camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 300);

      this.renderer = new THREE.WebGLRenderer({ antialias: this.gfx.antialias !== false, powerPreference: 'high-performance' });
      this.applyRenderResolution();
      if (THREE.SRGBColorSpace) this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.host.appendChild(this.renderer.domElement);

      const shaderType = typeof mc.getCurrentShaderType === 'function' ? mc.getCurrentShaderType() : null;
      if (typeof mc.getLightSetupForShader === 'function') {
        try {
          const setup = mc.getLightSetupForShader(shaderType);
          if (typeof setup === 'function') setup(this.scene);
          else if (Array.isArray(setup)) setup.forEach((l) => this.scene.add(l));
          else if (setup?.isObject3D) this.scene.add(setup);
        } catch (_) {}
      } else if (typeof mc.addDefaultLights === 'function') {
        try { mc.addDefaultLights(this.scene); } catch (_) {}
      }

      const hemiLight = new THREE.HemisphereLight(0xffffff, 0xf2f2f2, 0.85);
      hemiLight.position.set(0, 45, 0);
      this.scene.add(hemiLight);

      const env = createWiiPlazaEnvironment(THREE);
      const plazaEnv = env.group;
      const shadowTex = env.shadowTex;
      this.scene.add(plazaEnv);
      this.plazaEnv = plazaEnv;
      this.shadowTex = shadowTex;
      this.floor = env.floor;
      this.floorUniforms = env.floorUniforms;
      this.reflDummy = env.floorUniforms.tReflect.value;
      this.shadowOverlay = env.shadowOverlay;
      this.shadowUniforms = env.shadowUniforms;
      this.basicTex = env.basicTex;
      this.centerRing = env.centerRing;
      this.centerDisc = null;
      this.themeTex = null;

      this.THREE = THREE;
      this._lf = new THREE.Vector3();
      this._lu = new THREE.Vector3();
      this.applyShadowSettings();
      this.applyReflectionSettings();
      this.applyTheme(this.gfx.theme);
      this.camTarget = { x: 0, z: 0 };
      this.dragButton = null;
      this.selectedActor = null;
      this.heldActor = null;
      this.grabCandidate = null;
      this.camResetting = false;
      this.camDistTarget = this.camDist;
      this.panVel.x = this.panVel.z = 0;
      this.orbitVel.a = this.orbitVel.p = 0;

      const dom = this.renderer.domElement;
      dom.addEventListener('pointerdown', this.onPointerDown);
      dom.addEventListener('contextmenu', (e) => e.preventDefault());
      dom.addEventListener('wheel', (e) => {
        e.preventDefault();
        this.camResetting = false;
        const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1) * 0.02; // deltaMode 1 = lines (Firefox)
        const clampDist = (v) => Math.max(6.0, Math.min(68.0, v));
        if (this.gfx.zoomMode === 'steps') {
          this.camDist = clampDist(this.camDist + delta); // jump straight there
          this.camDistTarget = this.camDist;
        } else {
          this.camDistTarget = clampDist(this.camDistTarget + delta); // updateCamera eases toward it
        }
      }, { passive: false });

      window.addEventListener('pointermove', this.onPointerMove);
      window.addEventListener('pointerup', this.onPointerUp);
      window.addEventListener('pointercancel', this.onPointerUp);
      window.addEventListener('keydown', this.onKeyDown);
      window.addEventListener('resize', this.onResize);

      // Start rendering right away so the plaza shows up instantly; Miis pop in as they load.
      let lastTime = performance.now();
      const tick = (now) => {
        if (!this.isOpen || session !== this.session) return;
        const cap = this.gfx.maxFps;
        if (cap > 0 && now - lastTime < 1000 / cap - 1.5) { // framerate cap: skip this display frame
          this.rafId = requestAnimationFrame(tick);
          return;
        }
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        this.countFrame(now);
        if (this.floorUniforms) this.floorUniforms.uTime.value = now / 1000; // drives the floor shimmer
        this.updateCamera(dt);
        this.updateAudioListener();
        this.updateActors(THREE, dt);
        this.prepareFrame();
        this.renderShadowMap();
        this.renderReflection();
        this.applyPassVisibility('_pMain'); // only Miis the camera can see are drawn
        this.renderer.render(this.scene, this.camera);
        this.restorePassVisibility();
        plazaFrame.active = false;
        this.updateLabels(THREE);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);

      this.miiRecords = await this.fetchSavedMiis();
      if (!this.isOpen || session !== this.session) return;
      this.updateCount();
      await this.spawnMissing(session);
    }

    // ---- Max Miis ---------------------------------------------------------------------------

    getCountText() {
      const target = Math.min(this.gfx.maxMiis, this.miiRecords.length);
      const n = this.actors.length;
      let text = `${n} Mii${n === 1 ? '' : 's'}`;
      if (n < target) text = `Loading ${n}/${target}...`;
      else if (this.miiRecords.length > n) text += ` (of ${this.miiRecords.length})`;
      return text;
    }

    showPillMessage(message, duration = 2600) {
      const el = this.overlay && this.overlay.querySelector('#mii-plaza-count');
      if (!el) return;
      clearTimeout(this._pillMessageTimer);
      el.classList.remove('roll-in');
      // Restart the small vertical roll animation without forcing a layout read.
      el.textContent = String(message);
      requestAnimationFrame(() => {
        if (!el.isConnected) return;
        el.classList.add('roll-in');
      });
      this._pillMessageTimer = setTimeout(() => {
        this._pillMessageTimer = null;
        if (!el.isConnected) return;
        el.classList.remove('roll-in');
        el.textContent = this.getCountText();
        requestAnimationFrame(() => {
          if (el.isConnected) el.classList.add('roll-in');
        });
      }, Math.max(700, duration));
    }

    updateCount() {
      const el = this.overlay && this.overlay.querySelector('#mii-plaza-count');
      if (!el) return;
      if (this._pillMessageTimer) return; // Keep the temporary status visible; the count is recomputed when it rolls back.
      el.textContent = this.getCountText();
    }

    // Build the runtime actor wrapper shared by normal spawning and live editor saves.
    _createActorFromBuilt(builtActor, idx, options = {}) {
      const position = options.position || (() => {
        const angle = Math.random() * Math.PI * 2;
        const dist = Math.sqrt(Math.random()) * (PLAZA_RADIUS - 3.0);
        return { x: Math.cos(angle) * dist, y: 0, z: Math.sin(angle) * dist };
      })();
      builtActor.wrapper.position.set(position.x, position.y || 0, position.z);
      builtActor.wrapper.rotation.y = options.rotationY ?? (Math.random() * Math.PI * 2);
      this.scene.add(builtActor.wrapper);
      patchSkeletonsOncePerFrame(builtActor.wrapper);
      if (builtActor.shadow) builtActor.shadow.visible = this.blobShadowsOn();

      const labelEl = document.createElement('div');
      labelEl.className = 'wii-name-tag';
      labelEl.textContent = builtActor.miiDisplayName;
      labelEl.style.display = this.showNames ? 'block' : 'none';
      this.host.appendChild(labelEl);

      const state = options.state || (Math.random() < 0.65 ? 'walk' : 'idle');
      const actor = {
        ...builtActor,
        labelEl,
        state,
        timer: options.timer ?? (state === 'inspect' ? 1e9 : 1.5 + Math.random() * 4.5),
        targetPos: options.targetPos || this.randomPlazaPoint(),
        speed: 0.95 + Math.random() * 0.25,
        walkPhase: Math.random() * Math.PI * 2,
        baseMiiY: builtActor.miiRoot.position.y,
        animType: ANIM_TYPES[Math.floor(Math.random() * ANIM_TYPES.length)],
        animTime: 0,
        lookTarget: null,
        lookTimer: 1 + Math.random() * 5,
        lookYaw: 0,
        vy: 0,
        holdHeadY: 1.0,
        holdDX: 0,
        holdDZ: 0,
        grabAction: null
      };
      if (actor.state === 'walk' && (actor.walkAction || actor.walkBase)) {
        this.switchClip(actor, actor.walkAction || actor.walkBase, 1.0);
      } else if (actor.idleActions.length > 0) {
        this.switchClip(actor, nextFromShuffleBag(actor), 1.0);
      }
      if (options.popIn !== false) this.beginPopIn(actor);
      return actor;
    }

    // Spawns Miis one at a time until there are `maxMiis` of them (or the library runs out).
    // actors[k] always corresponds to miiRecords[k]: spawning appends, trimming pops from the end.
    async spawnMissing(session) {
      if (this.spawningSession === session) return;
      this.spawningSession = session;
      try {
        while (
          this.isOpen &&
          session === this.session &&
          this.actors.length < Math.min(this.gfx.maxMiis, this.miiRecords.length)
        ) {
          const i = this.actors.length;
          if (!Number.isFinite(this._lodMaxResourceType)) {
            const mc = getMC();
            try {
              this._lodMaxResourceType = typeof mc.getSelectedFFLResourceType === 'function'
                ? Math.max(0, Math.min(2, Math.round(Number(await mc.getSelectedFFLResourceType()) || 0)))
                : 2;
            } catch (_) { this._lodMaxResourceType = 2; }
            // MII_PLAZA_LOD_RESPONSIVE_V1
            // Warm only the next lower tier while the first Mii is being built.
            // This avoids loading every parsed FFL archive into RAM up front.
            if (this._lodMaxResourceType > 0 && !this._lodWarmPromise) {
              const lowerTier = this._lodMaxResourceType - 1;
              if (typeof mc.createFFLModuleForResourceType === 'function') {
                this._lodWarmPromise = Promise.resolve()
                  .then(() => mc.createFFLModuleForResourceType(lowerTier))
                  .catch((err) => console.warn('[MiiPlaza] Background LOD warm-up failed:', err));
              }
            }
          }
          const position = this.randomPlazaPoint();
          const cameraPosition = this.camera ? this.camera.position : { x: 0, y: 0, z: 0 };
          const initialDistance = Math.hypot(
            position.x - cameraPosition.x,
            (position.y || 0) - cameraPosition.y,
            position.z - cameraPosition.z
          );
          const initialLodType = (this.gfx.lodEnabled === false || i === 0)
            ? this._lodMaxResourceType
            : choosePlazaResourceLod(this._lodMaxResourceType, initialDistance, null, this.gfx.lodDistance);
          const builtActor = await buildFullMiiActor(this.THREE, this.miiRecords[i], this.shadowTex, i, initialLodType);
          if (!this.isOpen || session !== this.session) return;
          if (this.actors.length !== i || i >= this.gfx.maxMiis) continue;
          this.actors.push(this._createActorFromBuilt(builtActor, i, { position }));
          this.updateCount();
        }
      } finally {
        if (this.spawningSession === session) this.spawningSession = null;
      }
      this.updateCount();
    }

    // ---- Pop-in animation (None / Fade in / Pop up) ------------------------------------------------

    beginPopIn(a) {
      const mode = this.gfx.popIn;
      if (mode !== 'fade' && mode !== 'pop') return;
      const spawn = { mode, t: 0, mats: [] };
      if (mode === 'fade') {
        const seen = new Set();
        a.wrapper.traverse((o) => {
          if (!o.material) return;
          for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
            if (!m || seen.has(m)) continue;
            seen.add(m);
            spawn.mats.push({ m, transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite });
            m.transparent = true;
            m.opacity = 0;
          }
        });
      } else {
        a.wrapper.scale.setScalar(0.001);
      }
      if (a.labelEl) a.labelEl.style.opacity = '0';
      a.spawn = spawn;
    }

    updatePopIn(a, dt) {
      const sp = a.spawn;
      sp.t += dt / (sp.mode === 'fade' ? POP_IN_FADE_TIME : POP_IN_POP_TIME);
      const t = Math.min(1, sp.t);
      if (sp.mode === 'fade') {
        const alpha = t * t * (3 - 2 * t);
        for (const e of sp.mats) e.m.opacity = e.opacity * alpha;
      } else {
        // ease-out-back: grows past full size, then settles back
        const c1 = POP_IN_BOUNCE;
        const c3 = c1 + 1;
        const k = t - 1;
        a.wrapper.scale.setScalar(Math.max(0.001, 1 + c3 * k * k * k + c1 * k * k));
      }
      if (a.labelEl) a.labelEl.style.opacity = String(Math.min(1, t * 1.6));
      if (t >= 1) this.finishPopIn(a);
    }

    finishPopIn(a) {
      const sp = a.spawn;
      if (!sp) return;
      for (const e of sp.mats) {
        e.m.opacity = e.opacity;
        e.m.transparent = e.transparent;
        e.m.depthWrite = e.depthWrite;
      }
      a.wrapper.scale.setScalar(1);
      if (a.labelEl) a.labelEl.style.opacity = '';
      a.spawn = null;
    }

    // Removes Miis from the end of the list until at most `maxMiis` remain.
    trimActors() {
      while (this.actors.length > this.gfx.maxMiis) {
        const a = this.actors[this.actors.length - 1];
        if (this.selectedActor === a) this.hideInfo();
        if (this.followActor === a) this.followActor = null;
        if (this.heldActor === a) {
          this.heldActor = null;
          if (this.renderer) this.renderer.domElement.style.cursor = '';
        }
        this.actors.pop();
        if (this.scene) this.scene.remove(a.wrapper);
        if (a.labelEl) a.labelEl.remove();
        if (a.animController && typeof a.animController.cleanup === 'function') {
          try { a.animController.cleanup(); } catch (_) {}
        }
      }
      this.updateCount();
    }

    setHighLimit(on) {
      this.gfx.highLimit = !!on;
      if (this.gfx.maxMiis > maxMiisLimit(this.gfx)) {
        this.setMaxMiis(maxMiisLimit(this.gfx)); // switching back to 500: trim the extras
        return;
      }
      savePlazaSettings(this.gfx);
    }

    setMaxMiis(n) {
      this.gfx.maxMiis = n;
      savePlazaSettings(this.gfx);
      if (!this.isOpen) return;
      this.trimActors();
      this.spawnMissing(this.session);
    }

    // ---- Anti-aliasing / pop-in / theme textures / shimmer --------------------------------------

    // Anti-aliasing is fixed when the WebGL context is created, so changing it restarts the plaza.
    setAntialias(on) {
      if (this.gfx.antialias === on) return;
      this.gfx.antialias = on;
      savePlazaSettings(this.gfx);
      if (this.isOpen) this.restartPlaza();
    }

    restartPlaza() {
      const wasSettings = this.isSettingsOpen();
      this.close();
      setTimeout(() => {
        this.open();
        if (wasSettings) setTimeout(() => { if (this.isOpen) this.openSettings(); }, 250);
      }, 60);
    }

    // Blinking off: stop the blinks and free the blink faces of every Mii right now. Blinking back on: the blink faces
    // are made when a Mii is built, so the plaza restarts (like anti-aliasing does).
    setBlinking(on) {
      if (this.gfx.blinking === on) return;
      this.gfx.blinking = on;
      plazaRuntime.blinking = on;
      savePlazaSettings(this.gfx);
      if (!this.isOpen) return;
      if (on) {
        this.restartPlaza();
        return;
      }
      for (const a of this.actors) this.unloadBlinkFace(a);
    }

    unloadBlinkFace(a) {
      a.canBlink = false;
      a.blinkAgain = false;
      const cm = a.built && a.built.charModel;
      if (!cm) return;
      if (a.blinkClosed) {
        try { cm.setExpression(0); } catch (_) {}
      }
      a.blinkClosed = false;
      const tex = cm.maskTextures && cm.maskTextures[BLINK_EXPRESSION];
      if (!tex) return;
      // free the GPU memory: any render target that owns the blink texture, then the texture itself. The array
      // entries are left in place (the model's own dispose() walks them), disposing twice is harmless.
      const freed = new Set();
      const free = (o) => {
        if (o && !freed.has(o) && typeof o.dispose === 'function') {
          freed.add(o);
          try { o.dispose(); } catch (_) {}
        }
      };
      for (const key of Object.keys(cm)) {
        const v = cm[key];
        if (!v || key === 'maskTextures') continue;
        if (Array.isArray(v)) { for (const item of v) if (item && item.texture === tex) free(item); }
        else if (v.texture === tex) free(v);
      }
      free(tex);
    }

    setMaxFps(v) {
      this.gfx.maxFps = Number.isFinite(v) ? Math.max(0, Math.min(FPS_CAP_MAX, Math.round(v))) : 0;
      savePlazaSettings(this.gfx);
    }

    setShowFps(on) {
      this.gfx.showFps = !!on;
      savePlazaSettings(this.gfx);
      this.applyFpsDisplay();
    }

    applyFpsDisplay() {
      const el = this.overlay && this.overlay.querySelector('#mii-plaza-fps');
      if (!el) return;
      el.style.display = this.gfx.showFps ? 'block' : 'none';
      this._fpsT = 0;
      this._fpsN = 0;
    }

    // Counts drawn frames and refreshes the readout twice a second
    countFrame(now) {
      if (!this.gfx.showFps) return;
      if (!this._fpsT) { this._fpsT = now; this._fpsN = 0; }
      this._fpsN++;
      const span = now - this._fpsT;
      if (span >= 500) {
        const el = this.overlay && this.overlay.querySelector('#mii-plaza-fps');
        if (el) el.textContent = Math.round((this._fpsN * 1000) / span) + ' FPS';
        this._fpsT = now;
        this._fpsN = 0;
      }
    }

    setPopIn(mode) {
      this.gfx.popIn = POP_IN_MODES.includes(mode) ? mode : 'fade';
      savePlazaSettings(this.gfx);
    }

    setTexFormat(fmt) {
      this.gfx.texFormat = fmt === 'png' ? 'png' : 'svg';
      savePlazaSettings(this.gfx);
      if (!this.isOpen) return;
      this.probeThemeSlots();
      const theme = PLAZA_THEMES.find((t) => t.id === this.gfx.theme);
      if (theme && !theme.builtin) {
        this.setThemeStatus('Reloading textures...');
        this.applyTheme(theme.id).then((ok) => { if (ok) this.setThemeStatus(this._themeNote || ''); });
      }
    }

    setShimmer(on) {
      this.gfx.shimmer = !!on;
      savePlazaSettings(this.gfx);
      const sel = this.overlay && this.overlay.querySelector('#mii-plaza-shimmerstyle-select');
      if (sel) sel.disabled = !this.gfx.shimmer;
      this.applyShimmer();
    }

    setShimmerStyle(style) {
      this.gfx.shimmerStyle = style === 'sharp' ? 'sharp' : 'soft';
      savePlazaSettings(this.gfx);
      this.applyShimmer();
    }

    applyShimmer() {
      if (!this.floorUniforms) return;
      const theme = PLAZA_THEMES.find((t) => t.id === this.gfx.theme);
      this.floorUniforms.uShimmer.value = theme && theme.shimmer && this.gfx.shimmer ? 1 : 0;
      this.floorUniforms.uShimmerSoft.value = this.gfx.shimmerStyle === 'sharp' ? 0 : 1;
    }

    // ---- 3D resolution -----------------------------------------------------------------------

    // Sizes the canvas' drawing buffer. The element itself always fills the window (CSS), so
    // picking and name tags are unaffected. The camera keeps the window's aspect ratio, which
    // means a custom size with a different aspect just gets non-square pixels instead of distortion.
    applyRenderResolution() {
      const r = this.renderer;
      if (!r || !this.host || !this.camera) return;
      const w = this.host.clientWidth || window.innerWidth;
      const h = this.host.clientHeight || window.innerHeight;
      const g = this.gfx;
      const gl = r.capabilities;
      const maxDim = Math.max(1024, Math.min(CUSTOM_RES_MAX, (gl && gl.maxTextureSize) || 4096));
      let bw;
      let bh;
      if (g.customResOn) {
        bw = g.customW;
        bh = g.customH;
      } else {
        const pr = Math.min(window.devicePixelRatio || 1, 2) * (g.resScale / 100);
        bw = w * pr;
        bh = h * pr;
      }
      bw = Math.max(16, Math.min(maxDim, Math.round(bw)));
      bh = Math.max(16, Math.min(maxDim, Math.round(bh)));
      r.setPixelRatio(1);
      r.setSize(bw, bh, false); // false = leave the canvas' CSS size alone
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }

    setResScale(pct) {
      this.gfx.resScale = Math.max(RES_SCALE_MIN, Math.min(RES_SCALE_MAX, Math.round(pct) || 100));
      savePlazaSettings(this.gfx);
      if (this.isOpen) {
        this.applyRenderResolution();
        this.applyReflectionSettings(); // reflection target follows the buffer size
      }
    }

    setCustomRes(on, w, h) {
      this.gfx.customResOn = !!on;
      this.gfx.customW = w;
      this.gfx.customH = h;
      savePlazaSettings(this.gfx);
      if (this.isOpen) {
        this.applyRenderResolution();
        this.applyReflectionSettings();
      }
    }

    // ---- Shadows (own shadow map; does not touch the scene's lights) -------------------------

    setShadowFilter(mode) {
      this.gfx.shadowFilter = mode === 'point' ? 'point' : 'linear';
      savePlazaSettings(this.gfx);
      if (this.shadowUniforms && this.shadowUniforms.uLinear) {
        this.shadowUniforms.uLinear.value = this.gfx.shadowFilter === 'linear' ? 1 : 0;
      }
    }

    setShadowRes(res) {
      this.gfx.shadows = SHADOW_RES_OPTIONS.includes(res) ? res : 1024;
      savePlazaSettings(this.gfx);
      if (this.isOpen) this.applyShadowSettings();
    }

    applyShadowSettings() {
      const THREE = this.THREE;
      if (!THREE || !this.scene) return;
      if (this.shadowUniforms && this.shadowUniforms.uLinear) {
        this.shadowUniforms.uLinear.value = this.gfx.shadowFilter === 'linear' ? 1 : 0;
      }
      if (this.shadowRT) {
        this.shadowRT.dispose();
        this.shadowRT = null;
      }
      const res = this.gfx.shadows;
      const supported =
        this.shadowOverlay && this.shadowUniforms && THREE.MeshDepthMaterial && THREE.OrthographicCamera &&
        THREE.WebGLRenderTarget && THREE.RGBADepthPacking !== undefined;
      if (res > 0 && supported) {
        // The map stores packed RGBA depth, so the texture itself must stay Nearest (hardware
        // bilinear would blend the packed bytes into nonsense). "Linear" is done in the shader.
        this.shadowRT = new THREE.WebGLRenderTarget(res, res, {
          minFilter: THREE.NearestFilter,
          magFilter: THREE.NearestFilter,
          format: THREE.RGBAFormat,
          type: THREE.UnsignedByteType,
          generateMipmaps: false,
          depthBuffer: true
        });
        if (!this.shadowCam) this.shadowCam = new THREE.OrthographicCamera(-30, 30, 30, -30, 1, 90);
        if (!this.shadowDepthMat) {
          this.shadowDepthMat = new THREE.MeshDepthMaterial({
            depthPacking: THREE.RGBADepthPacking,
            side: THREE.DoubleSide
          });
        }
        this.shadowUniforms.tShadow.value = this.shadowRT.texture;
        this.shadowUniforms.uTexel.value = 1 / res;
        this.shadowUniforms.uDepthRange.value = this.shadowCam.far - this.shadowCam.near;
      } else if (res > 0) {
        console.warn('[MiiPlaza] shadow maps need MeshDepthMaterial/OrthographicCamera from THREE; disabled.');
      }
      const on = !!this.shadowRT;
      if (this.floorUniforms) this.floorUniforms.uShadowOn.value = on ? 1 : 0;
      this.syncShadowOverlay();
      for (const a of this.actors) if (a.shadow) a.shadow.visible = this.blobShadowsOn(); // blob shadows only for Shadows > Blob (not with Off)
    }

    // The round blob under each Mii: shown for Shadows > Blob, not for Shadows > Off
    blobShadowsOn() {
      return !this.shadowRT && this.gfx.shadows !== -1;
    }

    // A lit floor (WaraWara) applies shadows inside its own lighting, so the flat shadow overlay is hidden for it.
    syncShadowOverlay() {
      if (!this.shadowOverlay) return;
      const lit = !!(this.floorUniforms && this.floorUniforms.uLit.value > 0.5);
      this.shadowOverlay.visible = !!this.shadowRT && !lit;
    }

    // ---- Per-frame preparation: who is needed by which pass, then one matrix update for the whole scene --------------
    setMatrixCulled(a, culled) {
      if (culled) {
        if (!a._mxCulled) {
          a.wrapper.updateMatrixWorld = noopUpdateMatrixWorld; // the scene update skips this Mii's whole subtree
          a._mxCulled = true;
        }
      } else if (a._mxCulled) {
        delete a.wrapper.updateMatrixWorld; // back to the normal method; the next scene update refreshes everything
        a._mxCulled = false;
      }
    }

    prepareFrame() {
      const THREE = this.THREE;
      if (!THREE || !this.scene || !this.camera) return;
      plazaFrame.id++;
      plazaFrame.active = true;

      // Does the reflection get redrawn this frame? (Low redraws every other frame.) If so, aim its camera now.
      this._reflThisFrame = false;
      if (this.reflRT) {
        const tier = REFLECTION_TIERS[this.gfx.reflections];
        this.reflFrame = (this.reflFrame || 0) + 1;
        if (tier && !(tier.every > 1 && this.reflFrame % tier.every !== 1)) {
          this.updateReflectionCamera();
          this._reflThisFrame = true;
          if (!this._reflFrustum) this._reflFrustum = new THREE.Frustum();
          this._pvm.multiplyMatrices(this.reflCam.projectionMatrix, this.reflCam.matrixWorldInverse);
          this._reflFrustum.setFromProjectionMatrix(this._pvm);
        }
      }

      const shadowOn = !!this.shadowRT;
      const sph = this._sphere;
      const baseR = sph.radius;
      for (const a of this.actors) {
        const air = a.state === 'held' || a.state === 'dropping';
        const px = a.wrapper.position.x;
        const pz = a.wrapper.position.z;
        const inView = air || a._inView !== false;
        let inShadow = inView;
        if (shadowOn && !inShadow) {
          sph.center.set(px, 0.7, pz);
          sph.radius = baseR + SHADOW_CASTER_MARGIN;
          inShadow = this._frustum.intersectsSphere(sph);
        }
        let inRefl = false;
        if (this._reflThisFrame) {
          if (air) inRefl = true;
          else {
            sph.center.set(px, 0.7, pz);
            sph.radius = baseR;
            inRefl = this._reflFrustum.intersectsSphere(sph);
          }
        }
        sph.radius = baseR;
        a._pMain = inView;
        a._pShadow = inShadow;
        a._pRefl = inRefl;
        // Miis nobody draws this frame don't need their matrices rebuilt either
        this.setMatrixCulled(a, !(inView || inShadow || inRefl));
      }
      this.scene.updateMatrixWorld(); // the one matrix update of the frame (the render calls no longer do it)
    }

    // Hides the Miis a pass doesn't need (flag = '_pMain' / '_pShadow' / '_pRefl'), so they cost no draw calls there
    applyPassVisibility(flag) {
      const list = this._passHidden || (this._passHidden = []);
      list.length = 0;
      for (const a of this.actors) {
        if (a[flag] === false && a.wrapper.visible) {
          a.wrapper.visible = false;
          list.push(a.wrapper);
        }
      }
    }

    restorePassVisibility() {
      const list = this._passHidden;
      if (!list) return;
      for (const w of list) w.visible = true;
      list.length = 0;
    }

    // Renders every Mii's depth as seen from the "sun" into shadowRT. The box follows the camera
    // target and zoom so the limited resolution is spent where you are looking.
    renderShadowMap() {
      if (!this.shadowRT || !this.renderer || !this.scene) return;
      const THREE = this.THREE;
      const r = this.renderer;
      const cam = this.shadowCam;
      const E = Math.max(14, Math.min(PLAZA_RADIUS + 6, this.camDist * 1.1));
      const step = (2 * E) / this.gfx.shadows;
      const cx = Math.round(this.camTarget.x / step) * step; // texel-snapped: no shimmer while panning
      const cz = Math.round(this.camTarget.z / step) * step;
      if (Math.abs(cam.right - E) > 0.01) {
        cam.left = -E;
        cam.right = E;
        cam.top = E;
        cam.bottom = -E;
        cam.updateProjectionMatrix();
      }
      const L = SHADOW_LIGHT_DIR;
      const len = Math.hypot(L[0], L[1], L[2]);
      const D = 45;
      cam.position.set(cx + (L[0] / len) * D, (L[1] / len) * D, cz + (L[2] / len) * D);
      cam.lookAt(cx, 0, cz);
      cam.updateMatrixWorld();
      this.shadowUniforms.uLightVP.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);

      const prevTarget = r.getRenderTarget();
      const prevBg = this.scene.background;
      const prevFog = this.scene.fog;
      const prevOverride = this.scene.overrideMaterial;
      const prevColor = this._tmpColor || (this._tmpColor = new THREE.Color());
      r.getClearColor(prevColor);
      const prevAlpha = r.getClearAlpha();

      this.plazaEnv.visible = false; // floor, ring and the shadow overlay itself
      this.scene.background = null;
      this.scene.fog = null;
      this.scene.overrideMaterial = this.shadowDepthMat;
      // face masks don't cast shadows: hide them for this pass only
      const hiddenMasks = this._hiddenMasks || (this._hiddenMasks = []);
      hiddenMasks.length = 0;
      for (const a of this.actors) {
        if (a.spawn && a.spawn.mode === 'fade' && a.wrapper.visible) {
          a.wrapper.visible = false; // still fading in: no shadow yet
          hiddenMasks.push(a.wrapper);
          continue;
        }
        if (!a.maskMeshes) continue;
        for (const m of a.maskMeshes) {
          if (m.visible) { m.visible = false; hiddenMasks.push(m); }
        }
      }
      this.applyPassVisibility('_pShadow'); // Miis whose shadow can't reach the view aren't drawn
      r.setRenderTarget(this.shadowRT);
      r.setClearColor(0xffffff, 1); // white = "nothing here" (far depth)
      r.clear();
      const prevSort = r.sortObjects;
      r.sortObjects = false; // depth only: draw order doesn't matter, so skip the sort
      r.render(this.scene, cam);
      r.sortObjects = prevSort;
      this.restorePassVisibility();

      for (const m of hiddenMasks) m.visible = true;
      hiddenMasks.length = 0;
      this.scene.overrideMaterial = prevOverride;
      this.scene.fog = prevFog;
      this.scene.background = prevBg;
      this.plazaEnv.visible = true;
      r.setRenderTarget(prevTarget);
      r.setClearColor(prevColor, prevAlpha);
    }

    // ---- Reflections (planar: the scene is drawn again from a camera mirrored through the floor) ----

    setReflFade(on) {
      this.gfx.reflFade = !!on;
      savePlazaSettings(this.gfx);
      if (this.isOpen) this.applyReflectionSettings();
    }

    setReflections(mode) {
      this.gfx.reflections = Object.prototype.hasOwnProperty.call(REFLECTION_TIERS, mode) ? mode : 'off';
      const fc = this.overlay && this.overlay.querySelector('#mii-plaza-reflfade-check');
      if (fc) fc.disabled = this.gfx.reflections === 'off';
      savePlazaSettings(this.gfx);
      if (this.isOpen) this.applyReflectionSettings();
    }

    applyReflectionSettings() {
      const THREE = this.THREE;
      if (!THREE || !this.renderer || !this.floorUniforms) return;
      if (this.reflRT) {
        if (this.reflRT.depthTexture) this.reflRT.depthTexture.dispose();
        this.reflRT.dispose();
        this.reflRT = null;
      }
      this.floorUniforms.uReflFade.value = 0;
      this.floorUniforms.tReflDepth.value = this.reflDummy;
      const tier = REFLECTION_TIERS[this.gfx.reflections];
      if (!tier || !THREE.WebGLRenderTarget || !THREE.PerspectiveCamera) {
        this.floorUniforms.uReflStrength.value = 0;
        this.floorUniforms.tReflect.value = this.reflDummy;
        return;
      }
      const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
      const opts = {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        generateMipmaps: false,
        depthBuffer: true
      };
      if (tier.samples) opts.samples = tier.samples; // MSAA (ignored where unsupported)
      const rw = Math.max(64, Math.round(size.x * tier.scale));
      const rh = Math.max(64, Math.round(size.y * tier.scale));
      let fadeOn = false;
      if (this.gfx.reflFade && THREE.DepthTexture) {
        try {
          opts.depthTexture = new THREE.DepthTexture(rw, rh); // read back to find how high each reflected pixel is
          fadeOn = true;
        } catch (_) {}
      }
      this.reflRT = new THREE.WebGLRenderTarget(rw, rh, opts);
      if (fadeOn) {
        this.floorUniforms.tReflDepth.value = this.reflRT.depthTexture;
        this.floorUniforms.uReflFadeH.value = REFLECTION_FADE_HEIGHT;
        this.floorUniforms.uReflFade.value = 1;
      }
      this.floorUniforms.tReflect.value = this.reflRT.texture;
      this.floorUniforms.uReflStrength.value = REFLECTION_STRENGTH;
      this.reflFrame = 0;
    }

    // Aims the mirrored camera and fills the floor's reflection uniforms (called from prepareFrame on redraw frames)
    updateReflectionCamera() {
      const THREE = this.THREE;
      const cam = this.camera;
      const vc = this.reflCam || (this.reflCam = new THREE.PerspectiveCamera());
      const pos = this._reflPos || (this._reflPos = new THREE.Vector3());

      // mirror image of the camera through the floor plane (y = 0)
      cam.getWorldPosition(pos);
      vc.position.set(pos.x, -pos.y, pos.z);
      vc.up.set(0, -1, 0);
      vc.lookAt(this.camTarget.x, -0.85, this.camTarget.z); // main camera looks at y = 0.85
      vc.projectionMatrix.copy(cam.projectionMatrix);
      if (vc.projectionMatrixInverse) vc.projectionMatrixInverse.copy(cam.projectionMatrixInverse);
      vc.updateMatrixWorld();

      // projective texture matrix: floor local position -> reflection texture uv
      const m = this.floorUniforms.uReflMatrix.value;
      m.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      m.multiply(vc.projectionMatrix);
      m.multiply(vc.matrixWorldInverse);
      this.floor.updateWorldMatrix(true, false);
      m.multiply(this.floor.matrixWorld);
      // clip space of the reflection pass -> world (used by the fading reflections)
      this.floorUniforms.uReflInvVP.value.multiplyMatrices(vc.matrixWorld, vc.projectionMatrixInverse);
    }

    renderReflection() {
      if (!this.reflRT || !this.renderer || !this.scene || !this.camera) return;
      if (!this._reflThisFrame) return; // Low: every other frame (decided in prepareFrame)
      const THREE = this.THREE;
      const r = this.renderer;
      const vc = this.reflCam;

      const prevTarget = r.getRenderTarget();
      const prevBg = this.scene.background;
      const prevColor = this._tmpColor || (this._tmpColor = new THREE.Color());
      r.getClearColor(prevColor);
      const prevAlpha = r.getClearAlpha();

      this.plazaEnv.visible = false; // the floor must not be in its own reflection
      this.scene.background = null;
      r.setRenderTarget(this.reflRT);
      r.setClearColor(0x000000, 0); // transparent where there is nothing to reflect
      r.clear();
      this.applyPassVisibility('_pRefl'); // only Miis whose reflection can be seen
      r.render(this.scene, vc);
      this.restorePassVisibility();

      this.scene.background = prevBg;
      this.plazaEnv.visible = true;
      r.setRenderTarget(prevTarget);
      r.setClearColor(prevColor, prevAlpha);
    }

    onPointerDown = (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      this.camResetting = false;
      this.dragButton = e.button;
      this.dragMoved = false;
      this.panVel.x = this.panVel.z = 0;   // touching the view stops any glide
      this.orbitVel.a = this.orbitVel.p = 0;
      this._lastMoveT = e.timeStamp;
      this.downPos = { x: e.clientX, y: e.clientY };
      this.lastMouse = { x: e.clientX, y: e.clientY };
      this.pointer.x = e.clientX;
      this.pointer.y = e.clientY;
      // A left press on a Mii's head may turn into a pick-up once the pointer travels a few px
      this.grabCandidate = e.button === 0 ? this.pickHeadAt(e.clientX, e.clientY) : null;
    };

    onPointerMove = (e) => {
      if (this.dragButton === null || !this.isOpen) return;
      this.pointer.x = e.clientX;
      this.pointer.y = e.clientY;
      if (!this.dragMoved) {
        if (Math.hypot(e.clientX - this.downPos.x, e.clientY - this.downPos.y) < DRAG_START_PX) return;
        this.dragMoved = true;
        this._lastMoveT = e.timeStamp;
        this.lastMouse = { x: e.clientX, y: e.clientY };
        if (this.grabCandidate && !this.heldActor) this.beginGrab(this.grabCandidate);
        return;
      }
      if (this.heldActor) return; // the held Mii follows the pointer inside updateActors
      const dx = e.clientX - this.lastMouse.x;
      const dy = e.clientY - this.lastMouse.y;
      this.lastMouse = { x: e.clientX, y: e.clientY };
      // velocity of the drag (smoothed), used for the momentum glide after release
      const dtv = Math.max(0.004, (e.timeStamp - (this._lastMoveT || e.timeStamp)) / 1000);
      this._lastMoveT = e.timeStamp;
      const blend = 0.45;

      if (this.dragButton === 2) {
        // Right-drag: orbit
        const sens = (this.gfx.orbitSens || 100) / 100;
        const oldPitch = this.camPitch;
        const dA = -dx * 0.0065 * sens;
        this.camAngle += dA;
        this.camPitch = Math.max(0.12, Math.min(1.18, this.camPitch + dy * 0.0055 * sens));
        const ov = this.orbitVel;
        ov.a += (dA / dtv - ov.a) * blend;
        ov.p += ((this.camPitch - oldPitch) / dtv - ov.p) * blend;
      } else {
        // Left-drag: pan (grab the ground and drag it)
        this.followActor = null; // dragging the view stops following
        const bx = this.camTarget.x;
        const bz = this.camTarget.z;
        const h = (this.host && this.host.clientHeight) || window.innerHeight;
        const worldPerPx = (0.768 * this.camDist) / h;
        const rightX = Math.cos(this.camAngle);
        const rightZ = -Math.sin(this.camAngle);
        const fwdX = -Math.sin(this.camAngle);
        const fwdZ = -Math.cos(this.camAngle);
        const fwdScale = 1 / Math.max(0.35, Math.sin(this.camPitch));
        this.camTarget.x += (-dx * rightX + dy * fwdScale * fwdX) * worldPerPx;
        this.camTarget.z += (-dx * rightZ + dy * fwdScale * fwdZ) * worldPerPx;
        const limit = PLAZA_RADIUS * 1.1;
        const len = Math.hypot(this.camTarget.x, this.camTarget.z);
        if (len > limit) {
          this.camTarget.x *= limit / len;
          this.camTarget.z *= limit / len;
        }
        const pv = this.panVel;
        pv.x += ((this.camTarget.x - bx) / dtv - pv.x) * blend;
        pv.z += ((this.camTarget.z - bz) / dtv - pv.z) * blend;
      }
    };

    onPointerUp = (e) => {
      if (this.dragButton === null) return;
      const wasClick = this.dragButton === 0 && !this.dragMoved;
      const held = this.heldActor;
      // Momentum only if the pointer was still moving when it was released (a pause = no fling)
      const flicked = this.dragMoved && !held && e.timeStamp - (this._lastMoveT || 0) < MOMENTUM_RELEASE_MS;
      if (this.dragButton === 2) {
        const ov = this.orbitVel;
        if (this.gfx.orbitMomentum && flicked) {
          ov.a = Math.max(-ORBIT_MAX_SPEED, Math.min(ORBIT_MAX_SPEED, ov.a));
          ov.p = Math.max(-ORBIT_MAX_SPEED, Math.min(ORBIT_MAX_SPEED, ov.p));
        } else {
          ov.a = ov.p = 0;
        }
      } else if (this.dragButton === 0) {
        const pv = this.panVel;
        const sp = Math.hypot(pv.x, pv.z);
        if (this.gfx.panMomentum && flicked && sp > 0) {
          const k = Math.min(1, PAN_MAX_SPEED / sp);
          pv.x *= k;
          pv.z *= k;
        } else {
          pv.x = pv.z = 0;
        }
      }
      this.dragButton = null;
      this.grabCandidate = null;
      if (held) {
        this.dropActor(held);
        return;
      }
      if (e.type === 'pointercancel') return;
      if (!wasClick || !this.isOpen || !this.renderer) return;
      if (e.target !== this.renderer.domElement) return;
      const actor = this.pickActorAt(e.clientX, e.clientY);
      if (actor) this.showInfo(actor);
      else this.hideInfo();
    };

    // Applies the Interface tab settings that act on the page: UI scale, hidden Show UI button, momentum.
    applyInterfaceSettings() {
      if (!this.overlay) return;
      const scale = Math.max(UI_SCALE_MIN, Math.min(UI_SCALE_MAX, this.gfx.uiScale || 100)) / 100;
      this.overlay.style.setProperty('--plaza-ui-scale', String(scale));
      this.overlay.classList.toggle('ui-btn-gone', !!this.gfx.hideToggleBtn);
      if (!this.gfx.panMomentum) this.panVel.x = this.panVel.z = 0;
      if (!this.gfx.orbitMomentum) this.orbitVel.a = this.orbitVel.p = 0;
    }

    toggleUI(force) {
      if (!this.overlay) return;
      const hide = typeof force === 'boolean' ? force : !this.overlay.classList.contains('ui-hidden');
      this.overlay.classList.toggle('ui-hidden', hide);
      if (hide) {
        this.hideInfo();
        this.closeSettings();
      }
      const btn = this.overlay.querySelector('#mii-plaza-uitoggle-btn');
      if (btn) btn.textContent = hide ? 'Show UI (press H to toggle)' : 'Hide UI (press H to toggle)';
      // With the button fully hidden, flash a hint so nobody gets stuck without a UI
      const toast = this.overlay.querySelector('#mii-plaza-toast');
      clearTimeout(this._toastTimer);
      if (toast) {
        toast.classList.remove('show');
        if (hide && this.gfx.hideToggleBtn) {
          toast.classList.add('show');
          this._toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
        }
      }
    }

    onKeyDown = (e) => {
      if (!this.isOpen) return;
      if (e.key === 'Escape') {
        if (this.isSettingsOpen()) this.closeSettings();
        else this.hideInfo();
      }
      else if ((e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        this.toggleUI();
      }
      else if ((e.key === 'r' || e.key === 'R') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const tag = e.target && e.target.tagName;
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        this.resetCamera();
      }
    };

    // ---- Picking up Miis by the head -------------------------------------------------------

    // Centre + radius of a Mii's head in world space, from the head model's bounds
    // (falls back to a point above the feet). Returns the radius, writes the centre into `out`.
    getHeadCenter(a, out) {
      const THREE = this.THREE;
      const head = a.built && a.built.headModel;
      if (head) {
        const box = this._hbox || (this._hbox = new THREE.Box3());
        const size = this._hsize || (this._hsize = new THREE.Vector3());
        box.setFromObject(head);
        if (!box.isEmpty()) {
          box.getCenter(out);
          box.getSize(size);
          return Math.min(0.5, Math.max(0.26, Math.max(size.x, size.y, size.z) * 0.55));
        }
      }
      out.set(a.wrapper.position.x, a.wrapper.position.y + 1.05, a.wrapper.position.z);
      return 0.3;
    }

    rayFromClient(clientX, clientY) {
      const THREE = this.THREE;
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndc = this._pickNdc || (this._pickNdc = new THREE.Vector2());
      const ray = this._pickRay || (this._pickRay = new THREE.Raycaster());
      ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
      ray.setFromCamera(ndc, this.camera);
      return ray;
    }

    pickHeadAt(clientX, clientY) {
      const THREE = this.THREE;
      if (!THREE || !this.camera || !this.renderer) return null;
      const ray = this.rayFromClient(clientX, clientY);
      const center = this._hcenter || (this._hcenter = new THREE.Vector3());
      let best = null;
      let bestT = Infinity;
      for (const a of this.actors) {
        if (a.state === 'held') continue;
        const r = this.getHeadCenter(a, center);
        if (ray.ray.distanceSqToPoint(center) <= r * r) {
          const t = center.distanceTo(ray.ray.origin);
          if (t < bestT) {
            bestT = t;
            best = a;
          }
        }
      }
      return best;
    }

    beginGrab(a) {
      const THREE = this.THREE;
      const c = this._hcenter || (this._hcenter = new THREE.Vector3());
      this.getHeadCenter(a, c);
      // where the head sits relative to the feet, so the head stays under the pointer
      a.holdHeadY = Math.max(0.8, c.y - a.wrapper.position.y);
      a.holdDX = c.x - a.wrapper.position.x;
      a.holdDZ = c.z - a.wrapper.position.z;
      a.state = 'held';
      a.timer = 1e9;
      a.animTime = 0;
      a.vy = 0;
      a.lookTarget = null;
      a.holdVx = 0;
      a.holdVz = 0;
      a.vx = 0;
      a.vz = 0;
      this.heldActor = a;
      if (this.renderer) this.renderer.domElement.style.cursor = 'grabbing';

      const pool = (a.grabActions || []).filter((x) => !isActionBlacklisted(a, x));
      a.grabAction = pool.length ? pool[Math.floor(Math.random() * pool.length)] : null;
      if (a.grabAction) this.switchClip(a, a.grabAction, 1.25);
    }

    dropActor(a) {
      this.heldActor = null;
      a.state = 'dropping';
      a.vy = 0;
      a.vx = 0;
      a.vz = 0;
      // Throw: carry the Mii's sideways speed from the moment of release (smoothed in updateHeldActor)
      if (this.gfx.throwMiis) {
        let vx = a.holdVx || 0;
        let vz = a.holdVz || 0;
        const sp = Math.hypot(vx, vz);
        if (sp > THROW_MIN_SPEED) {
          const k = Math.min(1, THROW_MAX_SPEED / sp);
          vx *= k;
          vz *= k;
          a.vx = vx;
          a.vz = vz;
          a.vy = Math.min(5, sp * k * THROW_LIFT); // a little upward toss
        }
      }
      if (this.renderer) this.renderer.domElement.style.cursor = '';
    }

    updateHeldActor(a, dt) {
      const pos = a.wrapper.position;
      a.animTime += dt;
      const px0 = pos.x;
      const pz0 = pos.z;
      pos.y += (HOLD_LIFT - pos.y) * Math.min(1, dt * 10);

      // follow the pointer on a horizontal plane at the head's current height
      const ray = this.rayFromClient(this.pointer.x, this.pointer.y).ray;
      if (ray.direction.y < -1e-4) {
        const t = (pos.y + a.holdHeadY - ray.origin.y) / ray.direction.y;
        if (t > 0 && t < 400) {
          let tx = ray.origin.x + ray.direction.x * t - a.holdDX;
          let tz = ray.origin.z + ray.direction.z * t - a.holdDZ;
          const maxR = PLAZA_RADIUS - 1.0;
          const r = Math.hypot(tx, tz);
          if (r > maxR) {
            tx *= maxR / r;
            tz *= maxR / r;
          }
          const k = Math.min(1, dt * 16); // a little lag makes it feel like it's dangling
          pos.x += (tx - pos.x) * k;
          pos.z += (tz - pos.z) * k;
        }
      }

      // track how fast the Mii is being carried (smoothed) so letting go can throw it
      if (dt > 0) {
        const kv = Math.min(1, dt * 14);
        a.holdVx = (a.holdVx || 0) + ((pos.x - px0) / dt - (a.holdVx || 0)) * kv;
        a.holdVz = (a.holdVz || 0) + ((pos.z - pz0) / dt - (a.holdVz || 0)) * kv;
      }

      // look at the camera while panicking
      const want = Math.atan2(this.camera.position.x - pos.x, this.camera.position.z - pos.z);
      let d = want - a.wrapper.rotation.y;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      a.wrapper.rotation.y += d * Math.min(1, dt * 6);

      if (!a.grabAction) this.applyProceduralPanic(a);
      this.syncShadow(a);
    }

    updateDroppingActor(a, dt) {
      const pos = a.wrapper.position;
      a.animTime += dt;
      if (pos.y > 0 || a.vy > 0) {
        a.vy -= HOLD_GRAVITY * dt;
        pos.y += a.vy * dt;
      }
      // A thrown Mii keeps its sideways speed: little drag in the air, more once it slides on the floor
      if (a.vx || a.vz) {
        pos.x += a.vx * dt;
        pos.z += a.vz * dt;
        const maxR = PLAZA_RADIUS - 1.0;
        const r = Math.hypot(pos.x, pos.z);
        if (r > maxR) {
          const nx = pos.x / r;
          const nz = pos.z / r;
          pos.x = nx * maxR;
          pos.z = nz * maxR;
          const vn = a.vx * nx + a.vz * nz;
          if (vn > 0) { // bounce off the plaza edge, losing some speed
            a.vx -= 1.55 * vn * nx;
            a.vz -= 1.55 * vn * nz;
          }
        }
        const f = Math.exp(-dt * (pos.y > 0 ? THROW_AIR_DRAG : THROW_SLIDE_FRICTION));
        a.vx *= f;
        a.vz *= f;
      }
      if (!a.grabAction) this.applyProceduralPanic(a);
      if (pos.y <= 0 && a.vy <= 0) {
        pos.y = 0;
        a.vy = 0;
        if (Math.hypot(a.vx || 0, a.vz || 0) <= THROW_STOP_SPEED) {
          // came to rest: stand up and carry on
          a.vx = 0;
          a.vz = 0;
          a.miiRoot.rotation.set(0, 0, 0);
          a.miiRoot.position.y = a.baseMiiY;
          a.grabAction = null;
          a.state = 'animate';
          a.animTime = 0;
          a.timer = 2.0 + Math.random() * 2.0;
          if (a.idleActions.length > 0) this.switchClip(a, nextFromShuffleBag(a), 1.0);
        }
      }
      this.syncShadow(a);
    }

    // Keeps the blob shadow on the floor (and smaller) while a Mii is in the air
    syncShadow(a) {
      if (!a.shadow) return;
      const h = a.wrapper.position.y;
      a.shadow.position.y = 0.012 - h;
      const s = 1 / (1 + h * 0.7);
      a.shadow.scale.set(s, s, 1);
    }

    applyProceduralPanic(a) {
      const t = a.animTime;
      a.miiRoot.rotation.z = Math.sin(t * 24) * 0.16;
      a.miiRoot.rotation.x = Math.sin(t * 19 + 1) * 0.09;
      a.miiRoot.position.y = a.baseMiiY + Math.abs(Math.sin(t * 14)) * 0.05;
    }

    resetCamera() {
      this.followActor = null;
      this.camResetting = true;
      this.camDistTarget = CAM_DEFAULT.dist;
      this.panVel.x = this.panVel.z = 0;
      this.orbitVel.a = this.orbitVel.p = 0;
    }

    // Click-picking: ray vs. a vertical segment through each Mii (robust for skinned meshes)
    pickActorAt(clientX, clientY) {
      const THREE = this.THREE;
      if (!THREE || !this.camera || !this.renderer) return null;
      const rect = this.renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1
      );
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, this.camera);
      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const onRay = new THREE.Vector3();
      let best = null;
      let bestT = Infinity;
      for (const a of this.actors) {
        if (isAirborne(a)) continue;
        const p = a.wrapper.position;
        p0.set(p.x, 0.05, p.z);
        p1.set(p.x, 1.35, p.z);
        const dSq = ray.ray.distanceSqToSegment(p0, p1, onRay);
        if (dSq < 0.55 * 0.55) {
          const t = onRay.distanceTo(ray.ray.origin);
          if (t < bestT) {
            bestT = t;
            best = a;
          }
        }
      }
      return best;
    }

    showInfo(actor) {
      if (isAirborne(actor)) return;
      if (this.selectedActor && this.selectedActor !== actor) this.releaseSelected();
      this.selectedActor = actor;

      actor.state = 'inspect';
      actor.timer = this.gfx.followMii ? FOLLOW_LINGER : 1e9; // follow mode: linger a moment, then wander off with the view following
      actor.animTime = 0;
      this.followActor = this.gfx.followMii ? actor : null;
      if (this.followActor) {
        this.camResetting = false;
        const d = Math.min(this.camDist, FOLLOW_ZOOM);
        this.camDistTarget = d;
        if (this.gfx.zoomMode === 'steps') this.camDist = d;
      }
      if (actor.idleActions.length > 0) {
        this.switchClip(actor, nextFromShuffleBag(actor), 1.0);
      }

      const card = this.overlay.querySelector('#mii-plaza-info');
      card.querySelector('#mii-plaza-info-name').textContent = actor.miiDisplayName;
      const rowsEl = card.querySelector('#mii-plaza-info-rows');
      rowsEl.innerHTML = '';
      let rows = [];
      try { rows = collectMiiInfo(actor); } catch (_) {}
      if (rows.length === 0) rows = [{ label: 'Info', value: 'No extra details saved' }];
      for (const r of rows) {
        const row = document.createElement('div');
        row.className = 'wii-info-row';
        const l = document.createElement('span');
        l.className = 'wii-info-label';
        l.textContent = r.label;
        const v = document.createElement('span');
        v.className = 'wii-info-value';
        if (r.color) {
          const sw = document.createElement('span');
          sw.className = 'wii-info-swatch';
          sw.style.background = r.color;
          v.appendChild(sw);
        }
        v.appendChild(document.createTextNode(r.value));
        row.append(l, v);
        rowsEl.appendChild(row);
      }
      // [EDIT] Edit Mii button — remove any existing one first (showInfo can be called repeatedly)
      const oldEdit = card.querySelector('#mii-plaza-edit-btn');
      if (oldEdit) oldEdit.remove();
      const editBtn = document.createElement('button');
      editBtn.id = 'mii-plaza-edit-btn';
      editBtn.className = 'wii-action-btn';
      editBtn.textContent = 'Edit Mii';
      editBtn.style.marginTop = '10px';
      editBtn.style.width = '100%';
      editBtn.addEventListener('click', () => this.editMii(actor));
      card.appendChild(editBtn);
      card.classList.add('active');
    }

    releaseSelected() {
      const a = this.selectedActor;
      if (a && a.state === 'inspect') a.timer = 0.05; // updateActors sends them back to walking
      this.selectedActor = null;
      this.followActor = null;
    }

    hideInfo() {
      this.releaseSelected();
      const card = this.overlay && this.overlay.querySelector('#mii-plaza-info');
      if (card) card.classList.remove('active');
    }

    randomPlazaPoint() {
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(Math.random()) * (PLAZA_RADIUS - 3.0);
      return { x: Math.cos(a) * r, z: Math.sin(a) * r };
    }

    gatherMiis() {
      this.hideInfo();
      this.sfx.playWhistle();
      const total = this.actors.length;
      const cols = Math.max(1, Math.ceil(Math.sqrt(total * 1.4)));
      const spacing = 1.65;

      this.actors.forEach((actor, idx) => {
        if (isAirborne(actor)) return;
        const row = Math.floor(idx / cols);
        const col = idx % cols;
        const offsetX = (col - (cols - 1) / 2) * spacing;
        const offsetZ = (row - 1) * spacing;
        actor.state = 'gather';
        actor.targetPos = { x: offsetX, z: offsetZ };
        actor.timer = 10.0;
        actor.speed = 1.75;
        if (actor.walkAction || actor.walkBase) this.switchClip(actor, actor.walkAction || actor.walkBase, actor.walkAction ? 1.5 : 1.0);
      });
    }

    scatterMiis() {
      this.hideInfo();
      this.actors.forEach((actor) => {
        if (isAirborne(actor)) return;
        actor.state = 'walk';
        actor.targetPos = this.randomPlazaPoint();
        actor.speed = 0.95 + Math.random() * 0.25;
        actor.timer = 4.0 + Math.random() * 6.0;
        if (actor.walkAction || actor.walkBase) this.switchClip(actor, actor.walkAction || actor.walkBase, 1.0);
      });
    }

    triggerGroupAnimation() {
      this.hideInfo();
      this.actors.forEach((actor) => {
        if (isAirborne(actor)) return;
        actor.state = 'animate';
        actor.animTime = 0;
        actor.timer = 3.2;
        if (actor.idleActions.length > 0) {
          this.switchClip(actor, nextFromShuffleBag(actor), 1.0);
        }
      });
    }

    forceMaximumLodForAll() {
      if (!Number.isFinite(this._lodMaxResourceType)) return;
      for (const actor of this.actors) actor._lodTimer = 0;
    }

    refreshLodTargets() {
      for (const actor of this.actors) actor._lodTimer = 0;
    }

    async prepareActorLOD(actor, targetType) {
      // Disabled: full-actor preparation duplicated bodies and animation controllers.
      // The head-only path builds only a temporary FFL representation when needed.
      return false;
    }

    // MII_PLAZA_HEAD_ONLY_LOD_REPLACEMENT_V2
    // Swap only the FFL head representation. The existing body, skeleton,
    // animation mixer/controller, wrapper, movement state and selection stay live.
    async rebuildActorLOD(actor, targetType) {
      if (!actor || this._lodBusy || !this.isOpen || !this.actors.includes(actor)) return;
      const mc = getMC();
      if (!mc || typeof mc.createFFLModuleForResourceType !== 'function' || typeof mc.createMiiModel !== 'function') return;
      if (!actor.built || !actor.built.miiGroup || !actor.built.bodyModel || !actor.built.headModel || actor._lodRebuilding) return;
      const index = this.actors.indexOf(actor);
      if (index < 0) return;
      const maxType = Number.isFinite(this._lodMaxResourceType) ? this._lodMaxResourceType : 2;
      targetType = Math.max(0, Math.min(maxType, Math.round(Number(targetType) || 0)));
      if (targetType === actor.lodResourceType) return;

      this._lodBusy = true;
      actor._lodRebuilding = true;
      let temporaryBuilt = null;
      let newHeadAttached = false;
      const oldHead = actor.built.headModel;
      const oldCharModel = actor.built.charModel;
      const oldHeadMetric = (() => {
        try {
          this.scene?.updateMatrixWorld(true);
          const box = new this.THREE.Box3().setFromObject(oldHead);
          const size = new this.THREE.Vector3();
          box.getSize(size);
          return Math.max(size.x, size.y, size.z);
        } catch (_) { return 0; }
      })();

      try {
        const mii = actor.mii || constructMiiFromRecord(mc, actor.entry);
        if (!mii) throw new Error('Could not reconstruct Mii data for head LOD');
        const additionalInfo = typeof mc.getAdditionalInfo === 'function'
          ? mc.getAdditionalInfo(mii)
          : { hatType: -1, acceType: -1, outfitType: -1, outfitVariant: 0 };
        const sources = [actor.entry, actor.entry?.additionalInfo, actor.entry?.meta].filter((s) => s && typeof s === 'object');
        for (const src of sources) {
          for (const k of [
            'outfitType', 'outfitVariant', 'eyeSclera', 'favorite', 'gender',
            'hatCommonColor', 'hatFavoriteColor', 'hatSecondaryColor', 'hatTertiaryColor', 'hatType',
            'pantsColor', 'shirtColor', 'shoesColor', 'special', 'transferred', 'facePaintColor',
            'personality', 'favoriteColor', 'hairTipColor', 'eyeRColor', 'mouthRotate', 'eyeShine',
            'hairTipX', 'hairTipY', 'hairColor', 'hairType',
            'acceType', 'accePrimaryColor', 'acceSecondaryColor', 'acceTertiaryColor', 'acceVariant'
          ]) {
            if (src[k] !== undefined && src[k] !== null) additionalInfo[k] = src[k];
          }
        }

        const selected = Number.isFinite(maxType) ? maxType : 2;
        const module = targetType >= selected
          ? (typeof mc.getFFLModule === 'function' ? mc.getFFLModule() : undefined)
          : await mc.createFFLModuleForResourceType(targetType);
        if (!this.isOpen || !this.actors.includes(actor)) return;

        const studioBytes = typeof mii.export === 'function' ? mii.export('studioData') : null;
        const shaderType =
          (typeof mc.getCurrentShaderType === 'function' ? mc.getCurrentShaderType() : null) ||
          localStorage.getItem('shaderType') || 'wiiu';

        // createMiiModel also creates a temporary body clone internally, but we
        // deliberately do not install it or create a second AnimationController.
        // Only its newly generated headModel/charModel are retained.
        temporaryBuilt = await mc.createMiiModel({
          data: studioBytes || actor.entry?.data || actor.entry?.studioData,
          additionalInfo,
          drawBody: true,
          expression: plazaRuntime.blinking ? [0, BLINK_EXPRESSION] : [0],
          module,
          renderer: typeof mc.getSharedRenderer === 'function' ? mc.getSharedRenderer() : undefined,
          type: 0,
          isTemporary: false,
          shaderType
        });

        if (!this.isOpen || !this.actors.includes(actor) || this.actors[index] !== actor) {
          try { temporaryBuilt?.charModel?.dispose?.(); } catch (_) {}
          return;
        }
        const newHead = temporaryBuilt?.headModel;
        const newCharModel = temporaryBuilt?.charModel;
        if (!newHead || !newCharModel) throw new Error('FFL head build did not return a head model and character model');

        const bodyName = actor.bodyModelName || (typeof mc.getDefaultBodyModelName === 'function' ? mc.getDefaultBodyModelName() : 'wiiu');
        if (typeof mc.Dp === 'function') {
          mc.Dp(actor.built.miiGroup, bodyName, actor.built.bodyModel, newHead);
        }
        if (newHead.parent) newHead.parent.remove(newHead);
        actor.built.miiGroup.add(newHead);
        newHeadAttached = true;
        actor.built.miiGroup.updateMatrixWorld(true);

        // Match the outgoing head's actual world-space size. This keeps the
        // plaza's shared head normalization and individual body height intact.
        try {
          const newBox = new this.THREE.Box3().setFromObject(newHead);
          const newSize = new this.THREE.Vector3();
          newBox.getSize(newSize);
          const newMetric = Math.max(newSize.x, newSize.y, newSize.z);
          const ratio = oldHeadMetric > 0.001 && newMetric > 0.001 ? oldHeadMetric / newMetric : 1;
          if (Number.isFinite(ratio) && ratio >= 0.5 && ratio <= 2) newHead.scale.multiplyScalar(ratio);
        } catch (sizeError) {
          console.warn('[MiiPlaza] Could not normalize replacement head size:', sizeError);
        }
        newHead.updateMatrixWorld(true);

        // Commit only after the replacement head has been generated and attached.
        if (oldHead.parent) oldHead.parent.remove(oldHead);
        actor.built.headModel = newHead;
        actor.built.charModel = newCharModel;
        actor.built.hatModel = temporaryBuilt.hatModel || null;
        actor.maskMeshes = collectFaceMaskMeshes(newHead, index);
        actor.canBlink = !!(
          plazaRuntime.blinking && newCharModel && typeof newCharModel.setExpression === 'function' &&
          newCharModel.maskTextures && newCharModel.maskTextures[0] &&
          newCharModel.maskTextures[BLINK_EXPRESSION]
        );
        actor.blinkClosed = false;
        if (actor.canBlink) {
          try { newCharModel.setExpression(0); } catch (_) {}
        }
        actor.lodResourceType = targetType;
        actor._lodTimer = 0.5;

        // The old face owns its FFL textures. Dispose only its character-model
        // resources; never dispose shared body geometry/materials or body mixers.
        try { oldCharModel?.dispose?.(); } catch (disposeError) {
          console.warn('[MiiPlaza] Old head resource cleanup failed:', disposeError);
        }
        // Detach the unused temporary body clone. Its GLTF geometry is shared
        // with the app's body-model cache, so intentionally do not dispose it.
        try {
          if (temporaryBuilt.bodyModel?.parent) temporaryBuilt.bodyModel.parent.remove(temporaryBuilt.bodyModel);
        } catch (_) {}
        console.log(`[MiiPlaza] Head-only LOD ${index + 1}: ${maxType} -> ${targetType}`);
      } catch (error) {
        if (newHeadAttached && temporaryBuilt?.headModel && actor.built.headModel !== temporaryBuilt.headModel) {
          try { temporaryBuilt.headModel.parent?.remove(temporaryBuilt.headModel); } catch (_) {}
        }
        try {
          if (temporaryBuilt?.charModel && actor.built.charModel !== temporaryBuilt.charModel) temporaryBuilt.charModel.dispose?.();
        } catch (_) {}
        console.warn('[MiiPlaza] Head-only LOD transition failed; keeping current Mii:', error);
      } finally {
        actor._lodRebuilding = false;
        this._lodBusy = false;
      }
    }

    updateActors(THREE, dt) {
      const mc = getMC();
      const defaultBodyName = typeof mc.getDefaultBodyModelName === 'function' ? mc.getDefaultBodyModelName() : 'wiiu';
      const animTypes = ANIM_TYPES;

      // Frustum for skipping rig work on Miis the camera can't see
      if (!this._frustum) {
        this._frustum = new THREE.Frustum();
        this._pvm = new THREE.Matrix4();
        this._sphere = new THREE.Sphere(new THREE.Vector3(), 1.3);
      }
      this.camera.updateMatrixWorld();
      this._pvm.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this._frustum.setFromProjectionMatrix(this._pvm);
      const maxR = PLAZA_RADIUS - 1.0;
      this._stepsThisFrame = 0;

      // Collision avoidance used to compare every Mii with every other one (n^2 pairs a frame). A grid of cells a little
      // wider than the push distance means each Mii only meets the ones next to it. Same pushes, a fraction of the work.
      const actorsNow = this.actors;
      const grid = this._grid || (this._grid = new Map());
      for (const cell of grid.values()) cell.length = 0;
      for (let i = 0; i < actorsNow.length; i++) {
        const q = actorsNow[i].wrapper.position;
        const key = Math.floor(q.x / COLLIDE_CELL) * 4096 + Math.floor(q.z / COLLIDE_CELL);
        let cell = grid.get(key);
        if (!cell) { cell = []; grid.set(key, cell); }
        cell.push(i);
      }

      for (let i = 0; i < this.actors.length; i++) {
        const a = this.actors[i];
        a.timer -= dt;
        if (a.spawn) this.updatePopIn(a, dt);

        // HEAD-ONLY LOD: keep the live body, skeleton and animation mixer untouched.
        a._lodTimer = Number.isFinite(a._lodTimer) ? a._lodTimer - dt : (0.06 + (i % 5) * 0.02);
        if (a._lodTimer <= 0) {
          a._lodTimer = 0.10 + (i % 4) * 0.02;
          if (!a._lodRebuilding && !a.spawn && this.actors.length > 0 && Number.isFinite(this._lodMaxResourceType)) {
            const cp = this.camera.position;
            const wp = a.wrapper.position;
            const lodDistance = Math.hypot(wp.x - cp.x, wp.y + 0.7 - cp.y, wp.z - cp.z);
            const desiredLod = this.gfx.lodEnabled === false
              ? this._lodMaxResourceType
              : choosePlazaResourceLod(this._lodMaxResourceType, lodDistance, a.lodResourceType, this.gfx.lodDistance);
            if (desiredLod !== a.lodResourceType && !this._lodBusy) this.rebuildActorLOD(a, desiredLod);
          }
        }

        // Collision avoidance between Miis
        if (!isAirborne(a)) {
          const ap = a.wrapper.position;
          const cx = Math.floor(ap.x / COLLIDE_CELL);
          const cz = Math.floor(ap.z / COLLIDE_CELL);
          for (let gx = cx - 1; gx <= cx + 1; gx++) {
            for (let gz = cz - 1; gz <= cz + 1; gz++) {
              const cell = grid.get(gx * 4096 + gz);
              if (!cell) continue;
              for (let k = 0; k < cell.length; k++) {
                const j = cell[k];
                if (j <= i) continue; // each pair once, like before
                const b = this.actors[j];
                if (isAirborne(b)) continue;
                const dx = ap.x - b.wrapper.position.x;
                const dz = ap.z - b.wrapper.position.z;
                const distSq = dx * dx + dz * dz;
                if (distSq > 0.0001 && distSq < 0.95) {
                  const dist = Math.sqrt(distSq);
                  const push = (1.0 - dist) * 1.4 * dt;
                  const nx = dx / dist;
                  const nz = dz / dist;
                  ap.x += nx * push;
                  ap.z += nz * push;
                  b.wrapper.position.x -= nx * push;
                  b.wrapper.position.z -= nz * push;
                }
              }
            }
          }
        }

        if (a.state === 'held') {
          this.updateHeldActor(a, dt);
        } else if (a.state === 'dropping') {
          this.updateDroppingActor(a, dt);
        } else if (a.state === 'walk' || a.state === 'gather') {
          const isJogging = a.state === 'gather';
          const timeScale = isJogging ? 1.5 : 1.0;

          if (a.walkAction) {
            this.switchClip(a, a.walkAction, timeScale);
          } else if (a.walkBase) {
            this.switchClip(a, a.walkBase, 1.0);
          }

          const dx = a.targetPos.x - a.wrapper.position.x;
          const dz = a.targetPos.z - a.wrapper.position.z;
          const dist = Math.hypot(dx, dz);

          if (dist < 0.25 || a.timer <= 0) {
            if (a.state === 'gather') {
              a.wrapper.rotation.y = Math.atan2(this.camera.position.x - a.wrapper.position.x, this.camera.position.z - a.wrapper.position.z);
            }
            if (!a.walkAction) { a.miiRoot.rotation.set(0, 0, 0); a.miiRoot.position.y = a.baseMiiY; a._waddling = false; }
            a.state = 'animate';
            a.animType = animTypes[Math.floor(Math.random() * animTypes.length)];
            a.animTime = 0;
            a.timer = 2.8 + Math.random() * 3.0;
            if (a.idleActions.length > 0) {
              this.switchClip(a, nextFromShuffleBag(a), 1.0);
            }
          } else {
            const desiredYaw = Math.atan2(dx, dz);
            let diff = desiredYaw - a.wrapper.rotation.y;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            a.wrapper.rotation.y += diff * Math.min(1, dt * 8);

            a.wrapper.position.x += Math.sin(a.wrapper.rotation.y) * a.speed * dt;
            a.wrapper.position.z += Math.cos(a.wrapper.rotation.y) * a.speed * dt;

            if (!a.walkAction) {
              a.walkPhase += dt * a.speed * 8.5;
              a.miiRoot.position.y = a.baseMiiY + Math.abs(Math.sin(a.walkPhase)) * (a.walkProc ? 0.02 : 0.03);
              if (a.walkProc === 'waddle') {
                a.miiRoot.rotation.z = Math.sin(a.walkPhase) * PROC_WADDLE;
                a._waddling = true;
              }
            }
          }
        } else {
          a.animTime += dt;
          a.animDt = dt;
          if (a.state === 'inspect' && this.camera) {
            const want = Math.atan2(this.camera.position.x - a.wrapper.position.x, this.camera.position.z - a.wrapper.position.z);
            let d = want - a.wrapper.rotation.y;
            while (d > Math.PI) d -= Math.PI * 2;
            while (d < -Math.PI) d += Math.PI * 2;
            a.wrapper.rotation.y += d * Math.min(1, dt * 6);
          }
          if (a.idleActions.length > 0 && (!a.currentAction || a.currentAction === a.walkAction || a._onWalkBase)) {
            this.switchClip(a, nextFromShuffleBag(a), 1.0);
          } else if (!a.idleActions.length) {
            this.applyProceduralIdle(a);
          } else if (a.currentAction && a.staticActions && a.staticActions.has(a.currentAction)) {
            this.applyProceduralIdle(a); // a held pose has no motion of its own: add the same bounce / sway / nod
          }
          // a clip that doesn't loop smoothly plays once, then the Mii settles into a standing idle
          if (a._playingOnce && a.currentAction) {
            const act = a.currentAction;
            const dur = (act.getClip && act.getClip().duration) || 0;
            if (act.paused || act.time >= dur - 0.04) {
              a._playingOnce = false;
              const stand = this.pickStandAction(a);
              if (stand) this.switchClip(a, stand, 1.0);
            }
          }

          if (a.timer <= 0 && !(a._playingOnce && a.timer > -6)) { // let a one-shot clip finish first
            a.miiRoot.position.y = a.baseMiiY;
            a.miiRoot.rotation.set(0, 0, 0);
            a.state = 'walk';
            a.speed = 0.95 + Math.random() * 0.25;
            a.targetPos = this.randomPlazaPoint();
            a.timer = 4.0 + Math.random() * 6.0;
            if (a.walkAction) this.switchClip(a, a.walkAction, 1.0);
          }
        }

        // Keep everyone on the plaza (collision pushes could nudge Miis past the rim)
        const px = a.wrapper.position.x;
        const pz = a.wrapper.position.z;
        const pr = Math.hypot(px, pz);
        if (pr > maxR) {
          a.wrapper.position.x = (px / pr) * maxR;
          a.wrapper.position.z = (pz / pr) * maxR;
        }

        this.updateHeadLook(a, dt);

        // Mixer + bone scaling + head attach are the expensive part: only pay for visible Miis
        this._sphere.center.set(a.wrapper.position.x, 0.7, a.wrapper.position.z);
        const seen = this._frustum.intersectsSphere(this._sphere);
        a._inView = seen;
        if (seen && a._mxCulled) this.setMatrixCulled(a, false); // back in view: its matrices are needed again
        if (!seen) continue;

        // A disposed controller can remain referenced briefly during an LOD swap.
        // Never update a controller after cleanup() has nulled its mixer.
        if (a.animController && a.animController.mixer && typeof a.animController.update === 'function') {
          a.animController.update(dt);
        } else if (a.animController && !a.animController.mixer) {
          // Detach the stale controller and its actions; the actor can still use
          // procedural movement while a valid model/controller is restored.
          a.animController = null;
          a.currentAction = null;
          a.actionKeys = null;
          a.walkAction = null;
          a.walkBase = null;
          a.idleActions = [];
          a._playingOnce = false;
        }
        if (a.walkProc === 'legs' && (a.state === 'walk' || a.state === 'gather')) this.applyProceduralWalk(a);
        this.constrainHead(a);
        if (a.built?.boneScaler && a.built?.bodyScale) {
          try {
            a.built.boneScaler.apply(a.built.bodyScale, { x: 1, y: 1, z: 1 });
          } catch (_) {}
        }

        if (typeof mc.Dp === 'function' && a.built?.miiGroup && a.built?.bodyModel && a.built?.headModel) {
          try {
            a.wrapper.updateMatrixWorld(true); // fresh matrices so Dp and the fix below agree
            mc.Dp(a.built.miiGroup, defaultBodyName, a.built.bodyModel, a.built.headModel);
            this.applyHeadPose(a, defaultBodyName);
          } catch (_) {}
        }
        this.guardDetachedHead(a);
        this.updateFootsteps(a, dt);
        this.updateBlink(a, dt);
      }
    }

    // Eyes shut for a moment every few seconds (sometimes twice). Only visible Miis get here.
    updateBlink(a, dt) {
      if (!a.canBlink) return;
      a.blinkTimer -= dt;
      if (a.blinkTimer > 0) return;
      try {
        if (!a.blinkClosed) {
          a.built.charModel.setExpression(BLINK_EXPRESSION);
          a.blinkClosed = true;
          a.blinkTimer = BLINK_TIME;
        } else {
          a.built.charModel.setExpression(0);
          a.blinkClosed = false;
          if (!a.blinkAgain && Math.random() < BLINK_DOUBLE_CHANCE) {
            a.blinkAgain = true;
            a.blinkTimer = 0.12;
          } else {
            a.blinkAgain = false;
            a.blinkTimer = BLINK_MIN_GAP + Math.random() * (BLINK_MAX_GAP - BLINK_MIN_GAP);
          }
        }
      } catch (_) {
        a.canBlink = false;
      }
    }

    // Bodies without a walk clip: swing the legs and arms from the bones on top of the "Wait" pose.
    // The swing axis is the Mii's left-right axis, converted into each bone's parent space once, so it
    // doesn't matter how each body model orients its bones. Runs after the mixer, before BoneScaler.apply.
    setupProceduralWalk(a) {
      const THREE = this.THREE;
      const root = (a.built && a.built.bodyModel) || a.miiRoot;
      if (!THREE || !root || !root.getObjectByName) return null;
      const find = (n) => root.getObjectByName(n) || null;
      const defs = [
        ['foot_l1', -1, 'leg'], ['foot_r1', 1, 'leg'],
        ['foot_l2', 1, 'knee'], ['foot_r2', -1, 'knee'],
        ['arm_l1', 1, 'arm'], ['arm_r1', -1, 'arm']
      ];
      a.miiRoot.updateMatrixWorld(true);
      const side = new THREE.Vector3(1, 0, 0).applyQuaternion(a.miiRoot.getWorldQuaternion(new THREE.Quaternion()));
      const pq = new THREE.Quaternion();
      const list = [];
      for (const [name, sign, kind] of defs) {
        const bone = find(name);
        if (!bone || !bone.parent) continue;
        bone.parent.getWorldQuaternion(pq);
        list.push({ bone, sign, kind, axis: side.clone().applyQuaternion(pq.clone().invert()) });
      }
      if (!this._pwq) this._pwq = new THREE.Quaternion();
      return (a.procBones = list);
    }

    applyProceduralWalk(a) {
      const list = a.procBones || this.setupProceduralWalk(a);
      if (!list || !list.length) return;
      const s = Math.sin(a.walkPhase);
      const c = Math.cos(a.walkPhase);
      const q = this._pwq;
      for (const e of list) {
        let ang;
        if (e.kind === 'leg') ang = e.sign * PROC_LEG_SWING * s;               // thigh: forward / back
        else if (e.kind === 'knee') ang = PROC_KNEE_BEND * Math.max(0, e.sign * c); // shin folds back while swinging forward
        else ang = e.sign * PROC_ARM_SWING * s;                                  // arm: opposite to the same-side leg
        // if the mixer left the bone alone since last frame, take our previous swing back off first
        if (e.out && e.bone.quaternion.equals(e.out)) e.bone.quaternion.premultiply(e.delta.invert());
        q.setFromAxisAngle(e.axis, ang);
        e.bone.quaternion.premultiply(q);
        if (!e.out) { e.out = e.bone.quaternion.clone(); e.delta = q.clone(); }
        e.out.copy(e.bone.quaternion);
        e.delta.copy(q);
      }
    }

    // Heads ignore the animation's own head rotation and stay at their rest rotation
    // (looking straight ahead). Runs after the mixer update and BEFORE BoneScaler.apply(),
    // which rebuilds each bone's matrix from position/quaternion/scale.
    constrainHead(a) {
      if (HELD_HEAD_FOLLOWS_ANIM && isAirborne(a)) return; // let the freak-out clip move the head
      if (a.headBone && a.headBind) a.headBone.quaternion.copy(a.headBind);
    }

    // Picks someone to glance at every few seconds and eases a yaw toward them (0 = forward).
    updateHeadLook(a, dt) {
      const wrapAngle = (v) => {
        while (v > Math.PI) v -= Math.PI * 2;
        while (v < -Math.PI) v += Math.PI * 2;
        return v;
      };
      const yawTo = (other) =>
        wrapAngle(
          Math.atan2(
            other.wrapper.position.x - a.wrapper.position.x,
            other.wrapper.position.z - a.wrapper.position.z
          ) - a.wrapper.rotation.y
        );

      a.lookTimer -= dt;
      if (a.state === 'inspect' || isAirborne(a)) {
        a.lookTarget = null;
      } else if (a.lookTimer <= 0) {
        if (a.lookTarget) {
          a.lookTarget = null;
          a.lookTimer = 3 + Math.random() * 7;
        } else {
          a.lookTimer = 3 + Math.random() * 7;
          if (Math.random() < HEAD_LOOK_CHANCE) {
            let best = null;
            let bestD = HEAD_LOOK_RANGE;
            for (const o of this.actors) {
              if (o === a) continue;
              const d = Math.hypot(
                o.wrapper.position.x - a.wrapper.position.x,
                o.wrapper.position.z - a.wrapper.position.z
              );
              if (d < bestD && Math.abs(yawTo(o)) < 1.4) {
                best = o;
                bestD = d;
              }
            }
            if (best) {
              a.lookTarget = best;
              a.lookTimer = 1.5 + Math.random() * 2.5;
            }
          }
        }
      }

      let desired = 0;
      if (a.lookTarget) {
        const diff = yawTo(a.lookTarget);
        if (Math.abs(diff) <= 1.4) {
          desired = Math.max(-HEAD_LOOK_MAX_YAW, Math.min(HEAD_LOOK_MAX_YAW, diff));
        } else {
          a.lookTarget = null;
        }
      }
      // a clicked Mii turns its head to the viewer and tilts it up (Settings > Interface > Look at viewer)
      let wantPitch = 0;
      if (a.state === 'inspect' && this.gfx.lookAtViewer !== false && this.camera) {
        const cp = this.camera.position;
        const dx = cp.x - a.wrapper.position.x;
        const dz = cp.z - a.wrapper.position.z;
        const flat = Math.max(0.01, Math.hypot(dx, dz));
        desired = Math.max(-HEAD_LOOK_MAX_YAW, Math.min(HEAD_LOOK_MAX_YAW, wrapAngle(Math.atan2(dx, dz) - a.wrapper.rotation.y)));
        wantPitch = Math.max(0.12, Math.min(LOOK_UP_MAX, Math.atan2(cp.y - (a.wrapper.position.y + 1.1), flat)));
      }
      a.lookPitch = (a.lookPitch || 0) + (wantPitch - (a.lookPitch || 0)) * Math.min(1, dt * 6);
      a.lookYaw += (desired - a.lookYaw) * Math.min(1, dt * 5);
    }

    // Places the head model on the head bone. The repo's Dp() copies the bone's WORLD rotation
    // into the head's LOCAL rotation, which is only right when nothing above the head is
    // rotated. In the plaza every Mii is yawed to walk around, so that rotation got applied
    // twice (heads turned away or backwards). Here the rotation is converted to local space,
    // then the glance yaw is added.
    applyHeadPose(a, bodyName) {
      const THREE = this.THREE;
      const head = a.built && a.built.headModel;
      if (!THREE || !head || !head.parent || !a.headBone) return;
      if (!this._hq) {
        this._hp = new THREE.Vector3();
        this._hs = new THREE.Vector3();
        this._hq = new THREE.Quaternion();
        this._hpq = new THREE.Quaternion();
        this._hyaw = new THREE.Quaternion();
        this._hup = new THREE.Vector3(0, 1, 0);
        this._hx = new THREE.Vector3(1, 0, 0);
        this._hpitch = new THREE.Quaternion();
      }
      a.headBone.matrixWorld.decompose(this._hp, this._hq, this._hs);
      head.parent.getWorldQuaternion(this._hpq);
      head.quaternion.copy(this._hpq.invert()).multiply(this._hq);
      if (bodyName === 'miitomo') head.rotation.z -= Math.PI / 2;
      if (Math.abs(a.lookPitch || 0) > 1e-4) { // tilt up (negative about the Mii's left-right axis)
        head.quaternion.premultiply(this._hpitch.setFromAxisAngle(this._hx, -a.lookPitch));
      }
      if (Math.abs(a.lookYaw) > 1e-4) {
        head.quaternion.premultiply(this._hyaw.setFromAxisAngle(this._hup, a.lookYaw));
      }
    }

    // Safety net: if a clip still sends the head flying, blacklist it immediately and move on.
    guardDetachedHead(a) {
      const THREE = this.THREE;
      const head = a.built && a.built.headModel;
      if (!THREE || !head || !a.currentAction) return;
      if (!this._gv1) {
        this._gv1 = new THREE.Vector3();
        this._gv2 = new THREE.Vector3();
      }
      head.getWorldPosition(this._gv1);
      a.wrapper.getWorldPosition(this._gv2);
      const d = this._gv1.distanceTo(this._gv2);
      if (Number.isFinite(d) && d <= HEAD_MAX_PLAZA_DISTANCE) {
        a.badHeadFrames = 0;
        return;
      }
      if (++a.badHeadFrames < 3) return;
      a.badHeadFrames = 0;

      const bad = a.currentAction;
      const key = a.actionKeys && a.actionKeys.get(bad);
      if (key === undefined) return;
      console.warn('[MiiPlaza] Head detached during clip, blacklisting:', key);
      headSanityCache.set(`${a.styleKey}|${key}`, false);
      a.idleActions = a.idleActions.filter((x) => x !== bad);
      a.idleBag = (a.idleBag || []).filter((x) => x !== bad);
      a.grabActions = (a.grabActions || []).filter((x) => x !== bad);
      if (a.grabAction === bad) a.grabAction = null;
      try { bad.stop(); } catch (_) {}
      a.currentAction = null;
      if (bad === a.walkAction) {
        a.walkAction = null;
      } else {
        const next = nextFromShuffleBag(a);
        if (next) this.switchClip(a, next, 1.0);
      }
    }

    applyProceduralIdle(a) {
      const t = a.animTime;
      a.miiRoot.position.y = a.baseMiiY;
      a.miiRoot.rotation.z = 0;
      switch (a.animType) {
        case 'jump':
          a.miiRoot.position.y = a.baseMiiY + Math.abs(Math.sin(t * 5.2)) * 0.28;
          break;
        case 'spin':
          a.wrapper.rotation.y += 4.8 * (a.animDt || 0.016);
          a.miiRoot.position.y = a.baseMiiY + Math.abs(Math.sin(t * 6)) * 0.06;
          break;
        case 'lookAround':
          a.miiRoot.rotation.y = Math.sin(t * 2.6) * 0.35;
          break;
        case 'nod':
          a.miiRoot.rotation.x = Math.abs(Math.sin(t * 5.5)) * 0.1;
          break;
        default:
          a.miiRoot.position.y = a.baseMiiY + Math.abs(Math.sin(t * 6.5)) * 0.08;
          a.miiRoot.rotation.z = Math.sin(t * 6.5) * 0.09;
          break;
      }
    }

    updateCamera(dt = 0.016) {
      if (!this.camera) return;
      if (this.camResetting) {
        const k = 1 - Math.exp(-dt * 8);
        const da = Math.atan2(Math.sin(CAM_DEFAULT.angle - this.camAngle), Math.cos(CAM_DEFAULT.angle - this.camAngle));
        this.camAngle += da * k;
        this.camPitch += (CAM_DEFAULT.pitch - this.camPitch) * k;
        this.camDist += (CAM_DEFAULT.dist - this.camDist) * k;
        this.camTarget.x -= this.camTarget.x * k;
        this.camTarget.z -= this.camTarget.z * k;
        if (
          Math.abs(da) < 0.002 &&
          Math.abs(CAM_DEFAULT.pitch - this.camPitch) < 0.002 &&
          Math.abs(CAM_DEFAULT.dist - this.camDist) < 0.02 &&
          Math.hypot(this.camTarget.x, this.camTarget.z) < 0.02
        ) {
          this.camAngle = CAM_DEFAULT.angle;
          this.camPitch = CAM_DEFAULT.pitch;
          this.camDist = CAM_DEFAULT.dist;
          this.camDistTarget = CAM_DEFAULT.dist;
          this.camTarget.x = 0;
          this.camTarget.z = 0;
          this.camResetting = false;
        }
      }
      if (!this.camResetting) {
        // Follow a selected Mii (see Settings > Interface > Follow selected Mii)
        const fa = this.followActor;
        if (fa && this.gfx.followMii && this.actors.includes(fa)) {
          const k = 1 - Math.exp(-dt * FOLLOW_EASE);
          this.camTarget.x += (fa.wrapper.position.x - this.camTarget.x) * k;
          this.camTarget.z += (fa.wrapper.position.z - this.camTarget.z) * k;
          this.panVel.x = this.panVel.z = 0;
        } else if (fa) {
          this.followActor = null;
        }
        // Momentum glide after a flick (only while no view drag is in progress)
        const draggingView = this.dragButton !== null && this.dragMoved && !this.heldActor;
        if (!draggingView) {
          const pv = this.panVel;
          if (pv.x * pv.x + pv.z * pv.z > 0.0004) {
            this.camTarget.x += pv.x * dt;
            this.camTarget.z += pv.z * dt;
            const limit = PLAZA_RADIUS * 1.1;
            const len = Math.hypot(this.camTarget.x, this.camTarget.z);
            if (len > limit) {
              this.camTarget.x *= limit / len;
              this.camTarget.z *= limit / len;
              pv.x = pv.z = 0; // ran into the edge of the plaza
            }
            const f = Math.exp(-dt * MOMENTUM_FRICTION_PAN);
            pv.x *= f;
            pv.z *= f;
          } else {
            pv.x = pv.z = 0;
          }
          const ov = this.orbitVel;
          if (Math.abs(ov.a) > 0.002 || Math.abs(ov.p) > 0.002) {
            this.camAngle += ov.a * dt;
            const np = this.camPitch + ov.p * dt;
            this.camPitch = Math.max(0.12, Math.min(1.18, np));
            if (this.camPitch !== np) ov.p = 0; // hit the top/bottom limit
            const f = Math.exp(-dt * MOMENTUM_FRICTION_ORBIT);
            ov.a *= f;
            ov.p *= f;
          } else {
            ov.a = ov.p = 0;
          }
        }
        // Zoom: ease toward the wheel's target distance (Steps mode jumps there instead)
        if (this.gfx.zoomMode === 'steps') {
          this.camDistTarget = this.camDist;
        } else {
          const diff = this.camDistTarget - this.camDist;
          if (Math.abs(diff) > 0.004) this.camDist += diff * (1 - Math.exp(-dt * ZOOM_SMOOTH_RATE));
          else this.camDist = this.camDistTarget;
        }
      } else {
        this.camDistTarget = this.camDist;
      }
      const x = Math.sin(this.camAngle) * Math.cos(this.camPitch) * this.camDist;
      const y = Math.max(1.4, Math.sin(this.camPitch) * this.camDist);
      const z = Math.cos(this.camAngle) * Math.cos(this.camPitch) * this.camDist;
      this.camera.position.set(this.camTarget.x + x, y, this.camTarget.z + z);
      this.camera.lookAt(this.camTarget.x, 0.85, this.camTarget.z);
    }

    updateLabels(THREE) {
      if (!this.showNames || !this.camera || !this.host) return;
      const w = this.host.clientWidth;
      const h = this.host.clientHeight;
      const pos = this._labelVec || (this._labelVec = new THREE.Vector3());

      for (const a of this.actors) {
        if (!a.labelEl) continue;
        pos.copy(a.wrapper.position);
        pos.y += 1.62;
        pos.project(this.camera);

        const x = Math.round((pos.x * 0.5 + 0.5) * w);
        const y = Math.round((-pos.y * 0.5 + 0.5) * h);
        // behind the camera or well outside the window: no need to keep it on screen
        const show = pos.z <= 1 && x > -160 && x < w + 160 && y > -50 && y < h + 70;
        if (show !== a._labelShown) {
          a.labelEl.style.display = show ? 'block' : 'none';
          a._labelShown = show;
          a._lx = a._ly = undefined;
        }
        if (show && (x !== a._lx || y !== a._ly)) {
          a._lx = x;
          a._ly = y;
          a.labelEl.style.transform = `translate(${x}px, ${y}px) translate(-50%, -100%)`;
        }
      }
    }

    // [EDIT] Open the Mii Editor for a specific actor, then return to the plaza on shutdown.
    editMii(actor) {
      if (!actor || !actor.mii) return;
      this._openEditor(actor.mii, actor, (actor.mii.gender || 0));
    }

    // [CREATE] Show a small Male/Female pop-up, then open the editor with a blank Mii.
    createMii() {
      const modal = this.overlay.querySelector('#mii-plaza-style-modal');
      if (modal) modal.classList.add('active');
    }

    _openEditor(miiSource, actor, gender) {
      const mc = getMC();
      const MiiEditor = mc && (mc.MiiEditor || window.MiiEditor);
      if (!MiiEditor) {
        this.showPillMessage('MiiEditor not reachable');
        console.error('[MiiPlaza] MiiEditor is not available.');
        return;
      }

      const editId = actor && actor.entry && actor.entry.id != null ? actor.entry.id : null;
      if (actor && editId == null) {
        this.showPillMessage('Cannot edit: library ID missing');
        console.error('[MiiPlaza] actor.entry.id is missing:', actor);
        return;
      }
      const actorIndex = actor ? this.actors.indexOf(actor) : -1;
      const returnState = {
        camAngle: this.camAngle, camPitch: this.camPitch, camDist: this.camDist,
        camTarget: { x: this.camTarget.x, z: this.camTarget.z },
        actorPosition: actor ? {
          x: actor.wrapper.position.x, y: actor.wrapper.position.y,
          z: actor.wrapper.position.z, rotY: actor.wrapper.rotation.y
        } : null,
        actor, wasSelected: !!actor && this.selectedActor === actor
      };
      this._returnState = returnState;

      try {
        const current = MiiEditor.getCurrentEditor && MiiEditor.getCurrentEditor();
        if (current) current.shutdown(false, false);
      } catch (err) {
        console.warn('[MiiPlaza] Could not close previous editor:', err);
      }
      this.pauseForEditor();
      const libEl = document.querySelector('.mii-library');
      if (libEl) libEl.style.display = 'none';

      let sourceData;
      if (miiSource) {
        try {
          sourceData = typeof miiSource.exportBase64 === 'function'
            ? miiSource.exportBase64('miic') : miiSource;
        } catch (err) {
          console.error('[MiiPlaza] Could not serialize Mii:', err);
          this.showPillMessage('Could not load Mii data');
          if (libEl) libEl.style.display = '';
          this.resumeFromEditor();
          return;
        }
      }

      const saveToLibrary = async (miiData) => {
        const url = actor ? `/api/library/${encodeURIComponent(String(editId))}` : '/api/library';
        const response = await fetch(url, {
          method: actor ? 'PATCH' : 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ data: miiData })
        });
        if (!response.ok) {
          let message = await response.text();
          try { const parsed = JSON.parse(message); if (parsed && parsed.message) message = parsed.message; } catch (_) {}
          throw new Error(`HTTP ${response.status}: ${message || response.statusText}`);
        }
        const body = await response.text();
        if (!body) return { ok: true };
        try { return JSON.parse(body); } catch (_) { return { ok: true }; }
      };

      const restorePlaza = async (selectionActor, focusNew = false) => {
        const libElAfter = document.querySelector('.mii-library');
        if (libElAfter) libElAfter.style.display = '';
        await new Promise((resolve) => setTimeout(resolve, 150));
        this.resumeFromEditor();
        if (selectionActor && this.actors.includes(selectionActor)) {
          this.showInfo(selectionActor);
          if (!focusNew) {
            this.camAngle = returnState.camAngle;
            this.camPitch = returnState.camPitch;
            this.camDist = returnState.camDist;
            this.camDistTarget = returnState.camDist;
            this.camTarget.x = returnState.camTarget.x;
            this.camTarget.z = returnState.camTarget.z;
          }
        } else {
          this.camAngle = returnState.camAngle;
          this.camPitch = returnState.camPitch;
          this.camDist = returnState.camDist;
          this.camDistTarget = returnState.camDist;
          this.camTarget.x = returnState.camTarget.x;
          this.camTarget.z = returnState.camTarget.z;
        }
      };

      try {
        new MiiEditor(
          gender,
          async (miiData, saved) => {
            let selectedAfter = null;
            let focusNew = false;
            if (saved === true && miiData) {
              try {
                const result = await saveToLibrary(miiData);
                const records = await this.fetchSavedMiis();
                const resultEntry = result && (result.entry || result.item || result.miiRecord || result.record);
                const resultId = resultEntry?.id ?? result?.id ?? result?.itemId ?? null;
                let savedEntry;
                if (actor) {
                  savedEntry = records.find((entry) => String(entry.id) === String(editId)) ||
                    (resultEntry && typeof resultEntry === 'object' ? resultEntry : null) ||
                    { ...actor.entry, data: miiData };
                } else {
                  savedEntry = (resultId != null && records.find((entry) => String(entry.id) === String(resultId))) ||
                    records.find((entry) => entry && entry.data === miiData) ||
                    (resultEntry && typeof resultEntry === 'object' ? resultEntry : null) ||
                    records[records.length - 1];
                }
                if (savedEntry && savedEntry.data == null) savedEntry = { ...savedEntry, data: miiData };
                if (!savedEntry) throw new Error('The library saved the Mii, but its updated record could not be found.');
                this.miiRecords = records;

                if (actor) {
                  let index = actorIndex >= 0 ? actorIndex : this.actors.indexOf(actor);
                  if (index < 0) index = records.findIndex((entry) => String(entry.id) === String(editId));
                  if (index < 0) throw new Error('Could not locate the edited Mii in the plaza.');
                  this.miiRecords[index] = savedEntry;
                  const position = returnState.actorPosition;
                  const built = await buildFullMiiActor(this.THREE, savedEntry, this.shadowTex, index);
                  const replacement = this._createActorFromBuilt(built, index, {
                    position, rotationY: position.rotY, state: 'inspect', popIn: false, timer: 1e9
                  });
                  const old = this.actors[index];
                  this.actors[index] = replacement;
                  if (this.selectedActor === old || returnState.wasSelected) this.selectedActor = replacement;
                  if (this.followActor === old) this.followActor = replacement;
                  if (old) {
                    if (this.scene) this.scene.remove(old.wrapper);
                    if (old.labelEl) old.labelEl.remove();
                    if (old.animController && typeof old.animController.cleanup === 'function') {
                      try { old.animController.cleanup(); } catch (_) {}
                    }
                  }
                  selectedAfter = replacement;
                  this.showPillMessage('Mii updated!');
                } else {
                  let index = records.findIndex((entry) => entry === savedEntry ||
                    (savedEntry.id != null && String(entry.id) === String(savedEntry.id)) ||
                    (entry.data != null && entry.data === miiData));
                  if (index < 0) {
                    this.miiRecords.push(savedEntry);
                    index = this.miiRecords.length - 1;
                  }
                  if (index >= this.gfx.maxMiis && index < maxMiisLimit(this.gfx)) {
                    this.setMaxMiis(index + 1);
                  }
                  if (index < 0) throw new Error('Could not locate the newly saved Mii in the library.');
                  // Resume first so any earlier records still loading finish in their canonical slots.
                  await new Promise((resolve) => setTimeout(resolve, 150));
                  this.resumeFromEditor();
                  await this.spawnMissing(this.session);
                  selectedAfter = this.actors[index] || null;
                  focusNew = true;
                  this.showPillMessage(selectedAfter ? 'Mii saved!' : 'Mii saved, but it is beyond the current plaza limit.');
                }
                console.log('[MiiPlaza] Library save succeeded:', result);
              } catch (err) {
                console.error('[MiiPlaza] Library save/refresh failed:', err);
                this.showPillMessage('Saved, but plaza refresh failed: ' + (err && err.message ? err.message : String(err)), 4200);
                if (returnState.wasSelected) selectedAfter = actor;
              }
            } else {
              this.showPillMessage('Mii editor closed without saving');
            }
            if (!this.isOpen) await restorePlaza(selectedAfter || (returnState.wasSelected ? actor : null), focusNew);
            else if (selectedAfter && this.actors.includes(selectedAfter)) {
              this.showInfo(selectedAfter);
              if (!focusNew) {
                this.camAngle = returnState.camAngle;
                this.camPitch = returnState.camPitch;
                this.camDist = returnState.camDist;
                this.camDistTarget = returnState.camDist;
                this.camTarget.x = returnState.camTarget.x;
                this.camTarget.z = returnState.camTarget.z;
              }
            }
          },
          sourceData,
          void 0,
          true
        );
      } catch (err) {
        console.error('[MiiPlaza] Failed to construct MiiEditor:', err);
        this.showPillMessage('Editor failed: ' + (err && err.message ? err.message : String(err)), 4200);
        restorePlaza(returnState.wasSelected ? actor : null, false);
      }
    }

    onResize = () => {
      if (!this.isOpen || !this.renderer || !this.camera || !this.host) return;
      const w = this.host.clientWidth;
      const h = this.host.clientHeight;
      this.applyRenderResolution();
      this.applyReflectionSettings(); // reflection target follows the canvas size
    };

    // [EDITOR] Pause the plaza for the editor: stop the tick loop + hide the overlay,
    // but keep the shared renderer alive (the editor uses getSharedRenderer()).
    pauseForEditor() {
      this.hideInfo();
      this.closeSettings();
      this.isOpen = false;
      if (this.rafId) { cancelAnimationFrame(this.rafId); this.rafId = null; }
      this.overlay.classList.remove('active');
      // Don't dispose the renderer — the editor needs it.
    }

    // [EDITOR] Resume the plaza after the editor closes.
    resumeFromEditor() {
      this.isOpen = true;
      this.overlay.classList.add('active');
      // Re-render
      const session = this.session;
      let lastTime = performance.now();
      const tick = (now) => {
        if (!this.isOpen || session !== this.session) return;
        const dt = Math.min(0.05, (now - lastTime) / 1000);
        lastTime = now;
        this.countFrame(now);
        if (this.floorUniforms) this.floorUniforms.uTime.value = now / 1000;
        this.updateCamera(dt);
        this.updateAudioListener();
        this.updateActors(this.THREE, dt);
        this.prepareFrame();
        this.renderShadowMap();
        this.renderReflection();
        this.applyPassVisibility('_pMain');
        this.renderer.render(this.scene, this.camera);
        this.restorePassVisibility();
        plazaFrame.active = false;
        this.updateLabels(this.THREE);
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    close() {
      this.hideInfo();
      this.closeSettings();
      this.toggleUI(false); // always come back with the UI visible
      this.isOpen = false;
      this.dragButton = null;
      window.removeEventListener('pointermove', this.onPointerMove);
      window.removeEventListener('pointerup', this.onPointerUp);
      window.removeEventListener('pointercancel', this.onPointerUp);
      window.removeEventListener('keydown', this.onKeyDown);
      this.heldActor = null;
      this.grabCandidate = null;
      this.camResetting = false;
      this.overlay.classList.remove('active');
      this.updateButtonVisibility();
      if (this.rafId) cancelAnimationFrame(this.rafId);
      this.rafId = null;
      window.removeEventListener('resize', this.onResize);
      for (const a of this.actors) {
        if (a.animController && typeof a.animController.cleanup === 'function') {
          try { a.animController.cleanup(); } catch (_) {}
        }
      }
      if (this.plazaEnv) {
        this.plazaEnv.traverse((o) => {
          if (o.geometry) o.geometry.dispose();
          if (o.material) {
            if (o.material.map) o.material.map.dispose();
            o.material.dispose();
          }
        });
        this.plazaEnv = null;
      }
      this._themeToken = (this._themeToken || 0) + 1; // cancels any theme still loading
      this.clearThemeAssets();
      if (this.basicTex) { this.basicTex.dispose(); this.basicTex = null; }
      this.centerRing = null;
      if (this.shadowRT) { this.shadowRT.dispose(); this.shadowRT = null; }
      if (this.reflRT) { this.reflRT.dispose(); this.reflRT = null; }
      if (this.shadowDepthMat) { this.shadowDepthMat.dispose(); this.shadowDepthMat = null; }
      if (this.reflDummy && this.reflDummy.dispose) this.reflDummy.dispose();
      this.reflDummy = null;
      this.shadowCam = null;
      this.reflCam = null;
      this.floor = null;
      this.floorUniforms = null;
      this.shadowOverlay = null;
      this.shadowUniforms = null;
      this.spawningSession = null;
      disposeShadowParts(this.shadowTex);
      this.shadowTex = null;
      this._frustum = null;
      if (this.renderer) {
        this.renderer.dispose();
        try { this.renderer.forceContextLoss(); } catch (_) {} // browsers cap live WebGL contexts
        this.renderer = null;
      }
      this.actors = [];
      this.host.innerHTML = '';
    }
  }

  function bootPlaza() {
    if (document.getElementById('mii-plaza-launch-btn')) return;
    const plaza = new MiiPlazaController();
    plaza.mountUI();
  }

  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', bootPlaza);
  } else {
    bootPlaza();
  }
})();
