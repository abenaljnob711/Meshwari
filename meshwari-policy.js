'use strict';
function calculateTripSettlement(finalFare, fixedCommission) {
  const fare = Number(finalFare), commission = Number(fixedCommission);
  if (!Number.isFinite(fare) || fare < 0 || !Number.isFinite(commission) || commission < 0) throw new TypeError('Invalid settlement values');
  const lockedCommission = Math.min(fare, commission);
  return { fareAmount: fare, commissionAmount: lockedCommission, driverNetAmount: fare - lockedCommission };
}
function isDriverEligible(driver, passengerProvince) {
  return Boolean(driver && driver.status === 'active' && driver.is_off_duty === false && driver.hasActiveTrip !== true && driver.province && passengerProvince && String(driver.province).trim().toLowerCase() === String(passengerProvince).trim().toLowerCase());
}
function publicDriverName(fullName) { return String(fullName || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join(' '); }
function publicPassengerName(nickname, fullName) { return String(nickname || '').trim() || String(fullName || '').trim().split(/\s+/).filter(Boolean)[0] || ''; }
module.exports = { calculateTripSettlement, isDriverEligible, publicDriverName, publicPassengerName };
