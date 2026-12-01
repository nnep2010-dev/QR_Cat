// Google Sheet → Extensions → Apps Script → paste this → Deploy → New deployment
// Type: Web app · Execute as: Me · Who has access: Anyone
// Copy the web app URL into SHEET_WEBHOOK_URL in .env

function doPost(e) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Leads')
           || SpreadsheetApp.getActiveSpreadsheet().insertSheet('Leads');
  var data = JSON.parse(e.postData.contents);
  var keys = Object.keys(data);
  if (sheet.getLastRow() === 0) sheet.appendRow(keys);
  var header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  sheet.appendRow(header.map(function (k) { return data[k] !== undefined ? data[k] : ''; }));
  return ContentService.createTextOutput('ok');
}
