import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  normalizeTCGPlayerString,
  normalizeTCGPlayerNumber,
  formatTCGPlayerCardName,
  formatTCGPlayerLine,
  exportDeckToTCGPlayer,
  exportShoppingListToTCGPlayer,
  exportListToTCGPlayer,
  copyTextToClipboard,
} from '../../utils/tcgplayerExport';

describe('tcgplayerExport', () => {
  describe('normalizeTCGPlayerString', () => {
    it('strips diacritics and accent marks for ASCII catalog lookup', () => {
      expect(normalizeTCGPlayerString('Chirrut Îmwe')).toBe('Chirrut Imwe');
      expect(normalizeTCGPlayerString('Padmé Amidala')).toBe('Padme Amidala');
      expect(normalizeTCGPlayerString('Café')).toBe('Cafe');
    });

    it('normalizes curly quotes and smart apostrophes to standard straight ASCII', () => {
      expect(normalizeTCGPlayerString('“You’re My Only Hope”')).toBe('"You\'re My Only Hope"');
      expect(normalizeTCGPlayerString('Grievous’s Wheel Bike')).toBe("Grievous's Wheel Bike");
      expect(normalizeTCGPlayerString('‘Hello’')).toBe("'Hello'");
    });

    it('normalizes excess whitespace and trims', () => {
      expect(normalizeTCGPlayerString('   Luke   Skywalker   ')).toBe('Luke Skywalker');
    });

    it('handles null, undefined, and non-string inputs safely', () => {
      expect(normalizeTCGPlayerString(null)).toBe('');
      expect(normalizeTCGPlayerString(undefined)).toBe('');
      expect(normalizeTCGPlayerString(123)).toBe('');
    });
  });

  describe('normalizeTCGPlayerNumber', () => {
    it('pads pure numeric integers to 3 digits', () => {
      expect(normalizeTCGPlayerNumber(8)).toBe('008');
      expect(normalizeTCGPlayerNumber('8')).toBe('008');
      expect(normalizeTCGPlayerNumber('42')).toBe('042');
      expect(normalizeTCGPlayerNumber('101')).toBe('101');
      expect(normalizeTCGPlayerNumber('008')).toBe('008');
    });

    it('strips fraction total/denominator from collector number', () => {
      expect(normalizeTCGPlayerNumber('008/252')).toBe('008');
      expect(normalizeTCGPlayerNumber('5/252')).toBe('005');
      expect(normalizeTCGPlayerNumber('101/264')).toBe('101');
    });

    it('preserves alphanumeric variant/suffix strings', () => {
      expect(normalizeTCGPlayerNumber('059F')).toBe('059F');
      expect(normalizeTCGPlayerNumber('P1')).toBe('P1');
    });

    it('handles empty, null, and undefined safely', () => {
      expect(normalizeTCGPlayerNumber('')).toBe('');
      expect(normalizeTCGPlayerNumber(null)).toBe('');
      expect(normalizeTCGPlayerNumber(undefined)).toBe('');
    });
  });

  describe('formatTCGPlayerCardName', () => {
    it('returns card name alone when subtitle is missing or empty', () => {
      expect(formatTCGPlayerCardName('Open Fire')).toBe('Open Fire');
      expect(formatTCGPlayerCardName('Open Fire', '')).toBe('Open Fire');
      expect(formatTCGPlayerCardName('Open Fire', null)).toBe('Open Fire');
    });

    it('joins name and subtitle with " - " when subtitle is present', () => {
      expect(formatTCGPlayerCardName('Luke Skywalker', 'Faithful Friend')).toBe(
        'Luke Skywalker - Faithful Friend'
      );
      expect(formatTCGPlayerCardName('Director Krennic', 'Aspiring to Authority')).toBe(
        'Director Krennic - Aspiring to Authority'
      );
    });

    it('normalizes diacritics and apostrophes in both name and subtitle', () => {
      expect(
        formatTCGPlayerCardName('Chirrut Îmwe', 'One with the Force')
      ).toBe('Chirrut Imwe - One with the Force');
      expect(
        formatTCGPlayerCardName('Gor', 'Grievous’s Pet')
      ).toBe("Gor - Grievous's Pet");
    });

    it('avoids duplicating subtitle if the name already contains it', () => {
      expect(
        formatTCGPlayerCardName(
          'Luke Skywalker - Faithful Friend',
          'Faithful Friend'
        )
      ).toBe('Luke Skywalker - Faithful Friend');
    });

    it('returns empty string if name is falsy', () => {
      expect(formatTCGPlayerCardName('', 'Subtitle')).toBe('');
      expect(formatTCGPlayerCardName(null, 'Subtitle')).toBe('');
    });
  });

  describe('formatTCGPlayerLine', () => {
    it('formats a standard card line with quantity, name, and set code', () => {
      const line = formatTCGPlayerLine({
        qty: 3,
        name: 'Open Fire',
        set: 'SOR',
      });
      expect(line).toBe('3 Open Fire [SOR]');
    });

    it('formats a card with subtitle and bracketed set code', () => {
      const line = formatTCGPlayerLine({
        qty: 1,
        name: 'Queen Amidala',
        subtitle: 'Championing Her People',
        set: 'SEC',
      });
      expect(line).toBe('1 Queen Amidala - Championing Her People [SEC]');
    });

    it('includes collector number at the end when provided', () => {
      const line = formatTCGPlayerLine({
        qty: 1,
        name: 'Queen Amidala',
        subtitle: 'Championing Her People',
        set: 'SEC',
        number: '101',
      });
      expect(line).toBe('1 Queen Amidala - Championing Her People [SEC] 101');
    });

    it('pads pure numeric card number to 3 digits', () => {
      const line = formatTCGPlayerLine({
        qty: 1,
        name: 'Hera Syndulla',
        subtitle: "Spectres' General",
        set: 'SOR',
        number: 8,
      });
      expect(line).toBe("1 Hera Syndulla - Spectres' General [SOR] 008");
    });

    it('uppercases lowercase set codes', () => {
      const line = formatTCGPlayerLine({
        qty: 2,
        name: 'Takedown',
        set: 'sor',
      });
      expect(line).toBe('2 Takedown [SOR]');
    });

    it('appends (Foil) when isFoil is true after collector number', () => {
      const line = formatTCGPlayerLine({
        qty: 1,
        name: 'Luke Skywalker',
        subtitle: 'Faithful Friend',
        set: 'SOR',
        number: '005',
        isFoil: true,
      });
      expect(line).toBe('1 Luke Skywalker - Faithful Friend [SOR] 005 (Foil)');
    });

    it('omits set brackets if set code is not provided', () => {
      const line = formatTCGPlayerLine({
        qty: 1,
        name: 'Vader',
        subtitle: 'Dark Lord',
      });
      expect(line).toBe('1 Vader - Dark Lord');
    });

    it('defaults quantity to 1 for missing or non-positive values', () => {
      expect(formatTCGPlayerLine({ name: 'Card', set: 'SOR' })).toBe('1 Card [SOR]');
      expect(formatTCGPlayerLine({ qty: 0, name: 'Card', set: 'SOR' })).toBe('1 Card [SOR]');
      expect(formatTCGPlayerLine({ qty: -5, name: 'Card', set: 'SOR' })).toBe('1 Card [SOR]');
    });

    it('returns empty string if name is missing', () => {
      expect(formatTCGPlayerLine({ qty: 1, set: 'SOR' })).toBe('');
    });
  });

  describe('exportDeckToTCGPlayer', () => {
    const cardDatabase = {
      SOR_008: { Name: 'Hera Syndulla', Subtitle: "Spectres' General", Set: 'SOR', Number: '008' },
      SOR_010: { Name: 'Darth Vader', Subtitle: 'Dark Lord of the Sith', Set: 'SOR', Number: '010' },
      SOR_021: { Name: 'Chopper Base', Set: 'SOR', Number: '021' },
      SOR_050: { Name: 'Consular Security Force', Set: 'SOR', Number: '050' },
      SOR_200: { Name: 'The Force Is With Me', Set: 'SOR', Number: '200' },
      JTL_045: { Name: 'R2-D2', Subtitle: 'Astromech Droid', Set: 'JTL', Number: '045' },
    };

    it('exports a complete deck with leader, base, and sorted main/sideboard cards with card numbers', () => {
      const deck = {
        name: 'Hera Deck',
        leaderId: 'SOR_008',
        baseId: 'SOR_021',
        cards: {
          SOR_050: 3,
          SOR_200: 1,
          JTL_045: 2,
        },
        sideboard: {
          JTL_045: 1, // Will be consolidated with the 2 from main deck -> 3
        },
      };

      const result = exportDeckToTCGPlayer(deck, cardDatabase);
      const lines = result.split('\n');

      expect(lines).toEqual([
        "1 Hera Syndulla - Spectres' General [SOR] 008",
        '1 Chopper Base [SOR] 021',
        '3 Consular Security Force [SOR] 050',
        '3 R2-D2 - Astromech Droid [JTL] 045',
        '1 The Force Is With Me [SOR] 200',
      ]);
    });

    it('supports Twin Suns decks with two leaders', () => {
      const deck = {
        name: 'Twin Suns Deck',
        leaderId: 'SOR_008',
        leaderId2: 'SOR_010',
        baseId: 'SOR_021',
        cards: { SOR_050: 1 },
      };

      const result = exportDeckToTCGPlayer(deck, cardDatabase);
      const lines = result.split('\n');

      expect(lines[0]).toBe("1 Hera Syndulla - Spectres' General [SOR] 008");
      expect(lines[1]).toBe('1 Darth Vader - Dark Lord of the Sith [SOR] 010');
      expect(lines[2]).toBe('1 Chopper Base [SOR] 021');
      expect(lines[3]).toBe('1 Consular Security Force [SOR] 050');
    });

    it('supports cardDatabase as an Array or Map', () => {
      const deck = {
        leaderId: 'SOR_008',
        baseId: 'SOR_021',
        cards: { SOR_050: 2 },
      };

      // Array
      const arrayResult = exportDeckToTCGPlayer(deck, Object.values(cardDatabase));
      expect(arrayResult).toContain("1 Hera Syndulla - Spectres' General [SOR] 008");
      expect(arrayResult).toContain('1 Chopper Base [SOR] 021');
      expect(arrayResult).toContain('2 Consular Security Force [SOR] 050');

      // Map
      const mapDb = new Map(Object.entries(cardDatabase));
      const mapResult = exportDeckToTCGPlayer(deck, mapDb);
      expect(mapResult).toContain("1 Hera Syndulla - Spectres' General [SOR] 008");
    });

    it('falls back to extracting set and number from card ID if card is missing in database', () => {
      const deck = {
        leaderId: 'UNKNOWN_999',
        baseId: 'SOR_021',
        cards: { SHD_001: 3 },
      };

      const result = exportDeckToTCGPlayer(deck, cardDatabase);
      expect(result).toContain('1 UNKNOWN_999 [UNKNOWN] 999');
      expect(result).toContain('1 Chopper Base [SOR] 021');
      expect(result).toContain('3 SHD_001 [SHD] 001');
    });

    it('throws error for invalid deck parameter', () => {
      expect(() => exportDeckToTCGPlayer(null)).toThrow('Invalid deck object');
      expect(() => exportDeckToTCGPlayer('invalid')).toThrow('Invalid deck object');
    });
  });

  describe('exportShoppingListToTCGPlayer', () => {
    it('formats gap cards from ShoppingList into TCGplayer lines with card numbers', () => {
      const gapCards = [
        {
          cardId: 'SOR_010',
          gap: 1,
          card: { Set: 'SOR', Number: '010', Name: 'Darth Vader', Subtitle: 'Dark Lord of the Sith' },
        },
        {
          cardId: 'SOR_050',
          gap: 3,
          card: { Set: 'SOR', Number: '050', Name: 'Consular Security Force' },
        },
      ];

      const text = exportShoppingListToTCGPlayer(gapCards);
      const lines = text.split('\n');

      expect(lines).toEqual([
        '1 Darth Vader - Dark Lord of the Sith [SOR] 010',
        '3 Consular Security Force [SOR] 050',
      ]);
    });

    it('applies (Foil) when foilRows indicates foil variant requested', () => {
      const gapCards = [
        {
          cardId: 'SOR_010',
          gap: 1,
          card: { Set: 'SOR', Number: '010', Name: 'Darth Vader', Subtitle: 'Dark Lord of the Sith' },
        },
        {
          cardId: 'SOR_050',
          gap: 2,
          card: { Set: 'SOR', Number: '050', Name: 'Consular Security Force' },
        },
      ];

      const text = exportShoppingListToTCGPlayer(gapCards, {
        foilRows: { SOR_010: true, SOR_050: false },
      });
      const lines = text.split('\n');

      expect(lines[0]).toBe('1 Darth Vader - Dark Lord of the Sith [SOR] 010 (Foil)');
      expect(lines[1]).toBe('2 Consular Security Force [SOR] 050');
    });

    it('returns empty string for empty or non-array gap cards', () => {
      expect(exportShoppingListToTCGPlayer([])).toBe('');
      expect(exportShoppingListToTCGPlayer(null)).toBe('');
      expect(exportShoppingListToTCGPlayer(undefined)).toBe('');
    });
  });

  describe('exportListToTCGPlayer', () => {
    it('formats wants or trade list lines into TCGplayer format with card numbers', () => {
      const lines = [
        {
          set: 'SOR',
          number: '010',
          name: 'Darth Vader',
          subtitle: 'Dark Lord of the Sith',
          finish: 'any',
          qty: 2,
        },
        {
          set: 'SOR',
          number: '005',
          name: 'Luke Skywalker',
          subtitle: 'Faithful Friend',
          finish: 'foil',
          qty: 1,
        },
        {
          set: 'SOR',
          number: '050',
          name: 'Consular Security Force',
          finish: 'standard',
          qty: 3,
        },
      ];

      const text = exportListToTCGPlayer(lines);
      const outputLines = text.split('\n');

      expect(outputLines).toEqual([
        '2 Darth Vader - Dark Lord of the Sith [SOR] 010',
        '1 Luke Skywalker - Faithful Friend [SOR] 005 (Foil)',
        '3 Consular Security Force [SOR] 050',
      ]);
    });

    it('handles empty or non-array inputs', () => {
      expect(exportListToTCGPlayer([])).toBe('');
      expect(exportListToTCGPlayer(null)).toBe('');
    });
  });

  describe('copyTextToClipboard', () => {
    const originalNavigator = global.navigator;

    beforeEach(() => {
      vi.restoreAllMocks();
    });

    afterEach(() => {
      global.navigator = originalNavigator;
    });

    it('writes to navigator.clipboard if available', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      global.navigator = {
        clipboard: {
          writeText: writeTextMock,
        },
      };

      const result = await copyTextToClipboard('test string');
      expect(result).toBe(true);
      expect(writeTextMock).toHaveBeenCalledWith('test string');
    });

    it('returns false when text is empty', async () => {
      const result = await copyTextToClipboard('');
      expect(result).toBe(false);
    });

    it('falls back to document.execCommand when navigator.clipboard is unavailable', async () => {
      global.navigator = {};
      const execCommandMock = vi.fn().mockReturnValue(true);
      const originalExecCommand = document.execCommand;
      document.execCommand = execCommandMock;

      try {
        const result = await copyTextToClipboard('fallback copy');
        expect(result).toBe(true);
        expect(execCommandMock).toHaveBeenCalledWith('copy');
      } finally {
        document.execCommand = originalExecCommand;
      }
    });

    it('returns false when copying fails in both clipboard and fallback', async () => {
      global.navigator = {
        clipboard: {
          writeText: vi.fn().mockRejectedValue(new Error('Failed')),
        },
      };

      const result = await copyTextToClipboard('test');
      expect(result).toBe(false);
    });
  });
});
