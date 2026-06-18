import { defineUnitPack } from '@ncb/sdk';
import { cron } from './triggers.js';

/** Inline clock glyph so the "Schedule" app has an icon without a static asset. */
const ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23f97316' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7v5l3 2'/%3E%3C/svg%3E";

const pack = defineUnitPack({
  key: 'schedule',
  displayName: 'Schedule',
  version: '0.1.0',
  iconUrl: ICON,
  // Schedule is a trigger-only pack — it contributes no executable units.
  units: [],
  triggers: [cron],
});

export default pack;
export { cron };
