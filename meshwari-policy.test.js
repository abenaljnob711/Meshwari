'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { calculateTripSettlement, isDriverEligible, publicDriverName, publicPassengerName } = require('./meshwari-policy');
test('fixed commission is locked as a fixed amount and net is final fare minus commission',()=>{assert.deepEqual(calculateTripSettlement(2500,500),{fareAmount:2500,commissionAmount:500,driverNetAmount:2000});});
test('commission cannot exceed final fare',()=>{assert.deepEqual(calculateTripSettlement(300,500),{fareAmount:300,commissionAmount:300,driverNetAmount:0});});
test('same-province matching requires active, online, idle driver',()=>{assert.equal(isDriverEligible({status:'active',is_off_duty:false,hasActiveTrip:false,province:'عدن'},'عدن'),true);assert.equal(isDriverEligible({status:'active',is_off_duty:false,province:'لحج'},'عدن'),false);assert.equal(isDriverEligible({status:'active',is_off_duty:true,province:'عدن'},'عدن'),false);});
test('driver name is limited to first two words',()=>assert.equal(publicDriverName('أحمد محمد علي'), 'أحمد محمد'));
test('passenger public name prefers nickname and otherwise first name',()=>{assert.equal(publicPassengerName('أبو علي','محمد أحمد'), 'أبو علي');assert.equal(publicPassengerName('','محمد أحمد'),'محمد');});
