import { describe, it, expect } from 'vitest';
import {
  OFFICIAL_CARDS_ENDPOINT,
  OFFICIAL_FILTERS_ENDPOINT,
  buildCardListUrl,
  buildFiltersUrl,
  MAX_PAGE_SIZE,
  normalizeOfficialSetCode,
  lexicalToCardText,
  mapPayloadPrintingToCard,
  extractPayloadPrintingsPage,
} from '../../officialCardApi.js';

const CAPTURED_UI_URL =
  'https://back.starwarsunlimited.com/api/card-database/cards?locale=en' +
  '&page=1&sort=-set._order&limit=24' +
  '&filters%5BprintingType%5D=default' +
  '&filters%5BcardTypes%5D%5B0%5D=leader' +
  '&filterMethods%5Baspects%5D=and&aspect=vigilance';

const paramsOf = (url) => new URL(url).searchParams;

describe('buildCardListUrl', () => {
  it('drops UI filters inherited from a captured browser URL', () => {
    const url = buildCardListUrl(CAPTURED_UI_URL, { page: 1, pageSize: 100 });
    const keys = [...paramsOf(url).keys()];

    expect(keys.some((k) => k.includes('cardTypes'))).toBe(false);
    expect(keys.some((k) => k.includes('aspect'))).toBe(false);
    expect(keys.some((k) => k.includes('sort'))).toBe(false);
  });

  it('defaults printingType to "all" so reprints (IC27) and Gift Box variants (G26) are included', () => {
    const params = paramsOf(buildCardListUrl(CAPTURED_UI_URL, { page: 1, pageSize: 100 }));
    expect(params.get('filters[printingType]')).toBe('all');
  });

  it('applies requested pagination and set filter', () => {
    const params = paramsOf(
      buildCardListUrl(null, { page: 3, pageSize: 50, setId: '6b06e1d076e7de9f9d5bbfd3' })
    );

    expect(params.get('page')).toBe('3');
    expect(params.get('limit')).toBe('50');
    expect(params.get('filters[sets][0]')).toBe('6b06e1d076e7de9f9d5bbfd3');
  });

  it('caps limit at MAX_PAGE_SIZE rather than silently over-requesting', () => {
    const params = paramsOf(buildCardListUrl(null, { page: 1, pageSize: 9999 }));
    expect(Number(params.get('limit'))).toBeLessThanOrEqual(MAX_PAGE_SIZE);
  });

  it('falls back to OFFICIAL_CARDS_ENDPOINT when nothing was captured', () => {
    const url = new URL(buildCardListUrl(null, { page: 1, pageSize: 100 }));
    const expected = new URL(OFFICIAL_CARDS_ENDPOINT);

    expect(url.origin).toBe(expected.origin);
    expect(url.pathname).toBe(expected.pathname);
    expect(url.searchParams.get('locale')).toBe('en');
  });

  it('builds the filters discovery URL with locale=en', () => {
    const url = new URL(buildFiltersUrl());
    expect(`${url.origin}${url.pathname}`).toBe(OFFICIAL_FILTERS_ENDPOINT);
    expect(url.searchParams.get('locale')).toBe('en');
  });
});

describe('normalizeOfficialSetCode', () => {
  it('maps official *WP Weekly Play codes onto canonical swu-db codes', () => {
    expect(normalizeOfficialSetCode('HMWWP')).toBe('HMWP');
    expect(normalizeOfficialSetCode('ASHWP')).toBe('ASHOP');
    expect(normalizeOfficialSetCode('LAWWP')).toBe('LAWP');
    expect(normalizeOfficialSetCode('SECWP')).toBe('SECOP');
    expect(normalizeOfficialSetCode('LOFWP')).toBe('LOFOP');
    expect(normalizeOfficialSetCode('JTLWP')).toBe('JTLOP');
  });

  it('preserves standard and official-only codes such as IC27 and G26', () => {
    expect(normalizeOfficialSetCode('ic27')).toBe('IC27');
    expect(normalizeOfficialSetCode('G26')).toBe('G26');
  });
});

describe('lexicalToCardText', () => {
  it('formats inline cost and exhaust icons inside action brackets using swu-db notation', () => {
    const ast = {
      root: {
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'Action [' },
              { type: 'icon', icon: 'cost_1' },
              { type: 'text', text: ',' },
              { type: 'icon', icon: 'exhaust' },
              { type: 'text', text: ', defeat a friendly unit]:' },
              { type: 'text', text: ' Draw a card.' },
            ],
          },
        ],
      },
    };

    expect(lexicalToCardText(ast)).toBe(
      'Action [C=1, Exhaust, defeat a friendly unit]: Draw a card.'
    );
  });

  it('formats inline cost icons in running prose with clean spacing', () => {
    const ast = {
      root: {
        children: [
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: 'If a friendly unit was defeated this phase, this unit costs' },
              { type: 'icon', icon: 'cost_2' },
              { type: 'text', text: 'less to play.' },
            ],
          },
          {
            type: 'paragraph',
            children: [{ type: 'text', text: '\u00a0' }],
          },
        ],
      },
    };

    expect(lexicalToCardText(ast)).toBe(
      'If a friendly unit was defeated this phase, this unit costs 2 resources less to play.'
    );
  });
});

describe('mapPayloadPrintingToCard', () => {
  it('maps a 2026 Gift Box (G26) printing with zero-padded number and Asmodee FrontArt', () => {
    const doc = {
      cardNumber: 1,
      set: { code: 'G26', name: '2026 Gift Box', releaseDate: null },
      rarity: { name: 'Uncommon' },
      variantType: { name: 'Gift Box', slug: 'gift-box' },
      cardImage: {
        url: 'https://cdn.svc.asmodee.net/production-payload-swu/card_medias/0001_SWHA029_Moff_Gideon.png',
      },
      url: '/card/abc?printing=def&locale=en',
      card: {
        title: 'Moff Gideon',
        subtitle: 'Cold Calling',
        unique: true,
        cost: 5,
        power: 3,
        hp: 6,
        types: [{ name: 'Unit' }],
        arenas: [{ name: 'Ground' }],
        aspects: [{ name: 'Vigilance' }, { name: 'Villainy' }],
        traits: [{ name: 'Imperial' }, { name: 'Official' }],
        keywords: [],
        reverse: null,
      },
    };

    const mapped = mapPayloadPrintingToCard(doc, 1700000000000);
    expect(mapped).toMatchObject({
      Set: 'G26',
      SetName: '2026 Gift Box',
      Number: '001',
      Name: 'Moff Gideon',
      Subtitle: 'Cold Calling',
      Type: 'Unit',
      Cost: 5,
      Power: 3,
      HP: 6,
      Rarity: 'Uncommon',
      VariantType: 'Gift Box',
      Unique: true,
      DoubleSided: false,
      Aspects: ['Vigilance', 'Villainy'],
      Traits: ['Imperial', 'Official'],
      Arenas: ['Ground'],
      FrontArt: 'https://cdn.svc.asmodee.net/production-payload-swu/card_medias/0001_SWHA029_Moff_Gideon.png',
    });
  });

  it('maps a double-sided Leader using reverse stats and back image', () => {
    const doc = {
      cardNumber: 1,
      set: { code: 'IC27', name: 'Icons 2027 Edition', releaseDate: '2026-11-20T00:00:00.000Z' },
      rarity: { name: 'Special' },
      variantType: { name: 'Standard', slug: 'standard' },
      cardImage: { url: 'https://cdn.svc.asmodee.net/front.png' },
      reverse: { cardImage: { url: 'https://cdn.svc.asmodee.net/back.png' } },
      card: {
        title: 'Darth Vader',
        subtitle: 'No One to Stop Us',
        unique: true,
        cost: null,
        power: 5,
        hp: 7,
        types: [{ name: 'Leader' }],
        arenas: [],
        aspects: [{ name: 'Vigilance' }, { name: 'Villainy' }],
        traits: [{ name: 'Force' }, { name: 'Imperial' }, { name: 'Sith' }],
        keywords: [],
        reverse: {
          cost: 7,
          power: 5,
          hp: 7,
          types: [{ name: 'Leader Unit' }],
          arenas: [{ name: 'Ground' }],
          abilityText: {
            root: {
              children: [{ type: 'paragraph', children: [{ type: 'text', text: 'On Attack: Draw a card.' }] }],
            },
          },
        },
      },
    };

    const mapped = mapPayloadPrintingToCard(doc, 1700000000000);
    expect(mapped.Cost).toBe(7);
    expect(mapped.DoubleSided).toBe(true);
    expect(mapped.BackArt).toBe('https://cdn.svc.asmodee.net/back.png');
    expect(mapped.BackText).toBe('On Attack: Draw a card.');
    expect(mapped.Arenas).toEqual(['Ground']);
    expect(mapped.VariantType).toBe('Normal');
  });

  it('omits zero Cost and Power on Bases', () => {
    const doc = {
      cardNumber: 20,
      set: { code: 'IC27', name: 'Icons 2027 Edition' },
      card: {
        title: 'City in the Clouds',
        cost: 0,
        power: 0,
        hp: 30,
        types: [{ name: 'Base' }],
      },
    };

    const mapped = mapPayloadPrintingToCard(doc);
    expect(mapped.HP).toBe(30);
    expect('Cost' in mapped).toBe(false);
    expect('Power' in mapped).toBe(false);
  });
});

describe('extractPayloadPrintingsPage', () => {
  it('combines leaders, bases, and other buckets and reports hasNextPage if any bucket continues', () => {
    const res = extractPayloadPrintingsPage({
      leaders: { docs: [{ id: 1 }], hasNextPage: false },
      bases: { docs: [], hasNextPage: false },
      other: { docs: [{ id: 2 }, { id: 3 }], hasNextPage: true },
    });

    expect(res.docs).toHaveLength(3);
    expect(res.hasNextPage).toBe(true);
  });
});
