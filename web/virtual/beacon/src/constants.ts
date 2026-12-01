// Timing constants of the Light_Window. Shared by patterns.ts and sound.ts so the
// beeps and the red flashes cannot drift apart. Values come from requirements 1.1-1.8
// and 8.1-8.6 and from .kiro/specs/beacon-firmware/design.md ("Patterns").
// All times are in milliseconds.

export const LEVEL1_BREATHE_PERIOD_MS = 4000;
/** Lowest intensity of the level 1 breathe, so the light never goes fully dark. */
export const LEVEL1_MIN_INTENSITY = 0.15;

export const LEVEL2_PERIOD_MS = 1000;
export const LEVEL2_ON_MS = 500;

export const LEVEL3_PERIOD_MS = 334;
export const LEVEL3_ON_MS = 167;

export const NO_DATA_PERIOD_MS = 3000;
export const NO_DATA_ON_MS = 100;
export const NO_DATA_INTENSITY = 0.3;

export const OFFLINE_PERIOD_MS = 4000;
export const OFFLINE_ON_MS = 2000;

/**
 * Siren tone (owner change to 8.6, which asked for a 2700 Hz beep): each beep is one rising
 * sweep from SIREN_LOW_HZ to SIREN_HIGH_HZ over the lit part of its red flash, like a fire alarm.
 */
export const SIREN_LOW_HZ = 650;
export const SIREN_HIGH_HZ = 1400;
export const LEVEL2_SOUND_LIMIT_MS = 30_000;
export const LEVEL3_SOUND_LIMIT_MS = 60_000;

/** The Light_Window shows offline when no State_Message arrives for this long. */
export const OFFLINE_AFTER_MS = 15_000;
