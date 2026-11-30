'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  positiveId, currencyPayload, countryPayload, regionPayload, cityPayload
} = require('../lib/geography-validation');

test('currency payload normalizes ISO code and supports zero to three minor digits', () => {
  assert.deepEqual(currencyPayload({code:'yer',nameAr:'الريال',nameEn:'Rial',minorUnit:0}),
    {code:'YER',nameAr:'الريال',nameEn:'Rial',minorUnit:0});
  assert.equal(currencyPayload({code:'US',nameAr:'دولار',nameEn:'Dollar',minorUnit:2}), null);
  assert.equal(currencyPayload({code:'USD',nameAr:'دولار',nameEn:'Dollar',minorUnit:4}), null);
});

test('country payload requires an ISO alpha-2 code, localized names and currency id', () => {
  assert.deepEqual(countryPayload({iso2:'ye',nameAr:'اليمن',nameEn:'Yemen',currencyId:'1'}),
    {iso2:'YE',nameAr:'اليمن',nameEn:'Yemen',currencyId:1});
  assert.equal(countryPayload({iso2:'YEM',nameAr:'اليمن',nameEn:'Yemen',currencyId:1}), null);
});

test('region and city payloads require valid parent ids and names', () => {
  assert.deepEqual(regionPayload({countryId:2,code:'adn',nameAr:'عدن',nameEn:'Aden'}),
    {countryId:2,code:'ADN',nameAr:'عدن',nameEn:'Aden'});
  assert.equal(regionPayload({countryId:0,nameAr:'عدن',nameEn:'Aden'}), null);
  assert.deepEqual(cityPayload({regionId:'3',nameAr:'المكلا',nameEn:'Mukalla'}),
    {regionId:3,nameAr:'المكلا',nameEn:'Mukalla'});
  assert.equal(cityPayload({regionId:3,nameAr:'',nameEn:'Mukalla'}), null);
});

test('positiveId rejects unsafe, fractional and non-positive identifiers', () => {
  assert.equal(positiveId('12'), 12);
  assert.equal(positiveId(0), null);
  assert.equal(positiveId(1.5), null);
  assert.equal(positiveId(Number.MAX_SAFE_INTEGER + 1), null);
});
