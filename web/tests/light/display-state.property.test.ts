import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { displayState, type Level } from '../../src/light/display-state';

const level = fc.constantFrom<Level>(0, 1, 2, 3);
const maybeLevel = fc.option(level, { nil: undefined });
const openLevels = fc.array(maybeLevel, { maxLength: 8 });

describe('Property 15: Display_State', () => {
  /**
   * **Validates: Requirements 17.1, 17.8**
   */
  it('is no-data before the first successful load, whatever the socket and incidents', () => {
    fc.assert(
      fc.property(fc.boolean(), openLevels, (socketUp, levels) => {
        expect(displayState({ listLoaded: false, socketUp, openLevels: levels })).toBe('no-data');
      }),
    );
  });

  /**
   * **Validates: Requirements 17.2**
   */
  it('is offline when loaded and the socket is down', () => {
    fc.assert(
      fc.property(openLevels, (levels) => {
        expect(displayState({ listLoaded: true, socketUp: false, openLevels: levels })).toBe('offline');
      }),
    );
  });

  /**
   * **Validates: Requirements 17.3**
   */
  it('is level 0 only when no incident is open, else the highest known level', () => {
    fc.assert(
      fc.property(openLevels, (levels) => {
        const result = displayState({ listLoaded: true, socketUp: true, openLevels: levels });
        const known = levels.filter((l): l is Level => l !== undefined);
        if (levels.length === 0) {
          expect(result).toBe(0);
        } else if (known.length === 0) {
          expect(result).toBe('no-data');
        } else {
          expect(result).toBe(Math.max(...known));
        }
        // 0 never comes from an open incident without a level (17.9); only
        // from no open incident or an explicit level 0 (10.11).
        if (result === 0) expect(levels.length === 0 || known.length > 0).toBe(true);
      }),
    );
  });

  /**
   * **Validates: Requirements 17.5, 17.9**
   */
  it('is no-data, never level 0, when open incidents have no level', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 8 }), (n) => {
        const levels = Array.from({ length: n }, () => undefined);
        expect(displayState({ listLoaded: true, socketUp: true, openLevels: levels })).toBe('no-data');
      }),
    );
  });
});
