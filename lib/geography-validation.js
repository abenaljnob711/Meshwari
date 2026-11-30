'use strict';

const clean = (value, max) => String(value ?? '').trim().slice(0, max);
const code = (value, pattern, max) => {
  const normalized = String(value ?? '').trim().toUpperCase();
  return normalized.length <= max && pattern.test(normalized) ? normalized : null;
};
const positiveId = value => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const localizedName = value => clean(value, 120);

function currencyPayload(body = {}) {
  const currencyCode = code(body.code, /^[A-Z]{3}$/, 3);
  const nameAr = clean(body.name_ar ?? body.nameAr, 100);
  const nameEn = clean(body.name_en ?? body.nameEn, 100);
  const minorUnit = Number(body.minor_unit ?? body.minorUnit);
  if (!currencyCode || !nameAr || !nameEn || !Number.isInteger(minorUnit) || minorUnit < 0 || minorUnit > 3) return null;
  return { code: currencyCode, nameAr, nameEn, minorUnit };
}

function countryPayload(body = {}) {
  const iso2 = code(body.iso2 ?? body.code, /^[A-Z]{2}$/, 2);
  const nameAr = clean(body.name_ar ?? body.nameAr, 120);
  const nameEn = clean(body.name_en ?? body.nameEn, 120);
  const currencyId = positiveId(body.currency_id ?? body.currencyId);
  if (!iso2 || !nameAr || !nameEn || !currencyId) return null;
  return { iso2, nameAr, nameEn, currencyId };
}

function regionPayload(body = {}) {
  const countryId = positiveId(body.country_id ?? body.countryId);
  const regionCode = clean(body.code, 24).toUpperCase();
  const nameAr = localizedName(body.name_ar ?? body.nameAr);
  const nameEn = localizedName(body.name_en ?? body.nameEn);
  if (!countryId || !nameAr || !nameEn || (regionCode && !/^[A-Z0-9_-]{1,24}$/.test(regionCode))) return null;
  return { countryId, code: regionCode || null, nameAr, nameEn };
}

function cityPayload(body = {}) {
  const regionId = positiveId(body.region_id ?? body.regionId);
  const nameAr = localizedName(body.name_ar ?? body.nameAr);
  const nameEn = localizedName(body.name_en ?? body.nameEn);
  if (!regionId || !nameAr || !nameEn) return null;
  return { regionId, nameAr, nameEn };
}

module.exports = { positiveId, currencyPayload, countryPayload, regionPayload, cityPayload };
