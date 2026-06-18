import { defineUnitPack } from '@ncb/sdk';
import { googleSheetsOAuth } from './auth.js';
import {
  // Read
  sheetsGetValues,
  sheetsGetSpreadsheet,
  sheetsGetRowById,
  sheetsGetManyRows,
  sheetsLookupRow,
  sheetsLookupRows,
  sheetsFindWorksheet,
  // Row write
  sheetsCreateRow,
  sheetsCreateRowAtTop,
  sheetsCreateMultipleRows,
  sheetsUpdateRow,
  sheetsDeleteRows,
  sheetsClearRows,
  // Sheet management
  sheetsCreateSpreadsheet,
  sheetsCreateWorksheet,
  sheetsCopyWorksheet,
  sheetsDeleteSheet,
  sheetsRenameSheet,
  sheetsChangeSheetProperties,
  sheetsCreateColumn,
  // Range / formatting
  sheetsAppendRows,
  sheetsCopyRange,
  sheetsSortRange,
  sheetsFormatCellRange,
  sheetsSetDataValidation,
  sheetsUpdateValues,
} from './units.js';
import { newSheetRow } from './triggers.js';

const pack = defineUnitPack({
  key: 'google_sheets',
  displayName: 'Google Sheets',
  version: '1.0.0',
  iconUrl: 'https://www.gstatic.com/images/branding/product/1x/sheets_2020q4_48dp.png',
  oauthProviders: [googleSheetsOAuth],
  units: [
    // Read
    sheetsGetValues,
    sheetsGetSpreadsheet,
    sheetsGetRowById,
    sheetsGetManyRows,
    sheetsLookupRow,
    sheetsLookupRows,
    sheetsFindWorksheet,
    // Row write
    sheetsCreateRow,
    sheetsCreateRowAtTop,
    sheetsCreateMultipleRows,
    sheetsUpdateRow,
    sheetsDeleteRows,
    sheetsClearRows,
    // Sheet management
    sheetsCreateSpreadsheet,
    sheetsCreateWorksheet,
    sheetsCopyWorksheet,
    sheetsDeleteSheet,
    sheetsRenameSheet,
    sheetsChangeSheetProperties,
    sheetsCreateColumn,
    // Range / formatting
    sheetsAppendRows,
    sheetsCopyRange,
    sheetsSortRange,
    sheetsFormatCellRange,
    sheetsSetDataValidation,
    sheetsUpdateValues,
  ],
  triggers: [newSheetRow],
});

export default pack;
export { googleSheetsOAuth, newSheetRow };
