(function (root, build) {
  'use strict';
  const cadence = build();
  if (typeof module === 'object' && module.exports) module.exports = cadence;
  else root.FrontdeskConflictCadence = cadence;
})(globalThis, function () {
  'use strict';

  const defaults = Object.freeze({ startStep: 10, durationMin: 10, durationMax: 1430, durationStep: 10 });
  const integerIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

  function valid(value) {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
      integerIn(value.startStep, 1, 120) &&
      integerIn(value.durationMin, 1, 1439) &&
      integerIn(value.durationMax, value.durationMin, 1439) &&
      integerIn(value.durationStep, 1, 1439));
  }

  function effective(frontdesk) {
    const value = frontdesk?.conflictCadence;
    if (!valid(value)) return defaults;
    const { startStep, durationMin, durationMax, durationStep } = value;
    return { startStep, durationMin, durationMax, durationStep };
  }

  function acceptsDuration(minutes, policy) {
    return integerIn(minutes, policy.durationMin, policy.durationMax) &&
      (minutes - policy.durationMin) % policy.durationStep === 0;
  }

  function durations(policy) {
    const result = [];
    for (let minutes = policy.durationMin; minutes <= policy.durationMax; minutes += policy.durationStep)
      result.push(minutes);
    return result;
  }

  function starts(first, last, policy) {
    if (!integerIn(first, 0, 2879) || !integerIn(last, first, first + 1439)) return [];
    const result = [];
    // The time value carries no calendar date. Match SQL's clock-minute grid
    // on each civil day, while the caller retains the original booking window.
    for (let absolute = first; absolute <= last; absolute++) {
      const minute = absolute % 1440;
      if (minute % policy.startStep === 0) {
        result.push(String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0'));
      }
    }
    return result;
  }

  return Object.freeze({ effective, valid, acceptsDuration, durations, starts });
});
