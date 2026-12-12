import test from "node:test";
import assert from "node:assert/strict";
import { mergeFreshestMsoSources, mergeMsoRecords, parseMsoWorkbook } from "./mso-workbook.mjs";

const headers = {
  standard: [
    "Obligation Date",
    "Stocks required under MSO (ML)",
    "Stocks required under MSO after s16A Temporary Reductions applied [1]",
    "Stock held under MSO (ML)",
    "Stock held under MSO (Days equivalent) [2]",
  ],
  kerosene: [
    "Obligation Date",
    "Stocks required under MSO (ML)",
    "Stock held under MSO (ML)",
    "Stock held under MSO (Days equivalent) [2]",
  ],
};

function workbookFor(date, requirements = { gasoline: 1106, kerosene: 677, diesel: 2827 }) {
  return {
    Sheets: {
      Gasoline: [headers.standard, [], [date, requirements.gasoline, 885, 1823, 43]],
      Kerosene: [headers.kerosene, [], [date, requirements.kerosene, 811, 30]],
      Diesel: [headers.standard, [], [date, requirements.diesel, 2262, 2871, 31]],
    },
  };
}

const fakeXlsx = { utils: { sheet_to_json: (sheet) => sheet } };

test("parses current workbook columns and reads rolled-over requirements from each row", () => {
  const records = parseMsoWorkbook(workbookFor(new Date("2026-10-05T13:00:00Z")), fakeXlsx);

  assert.deepEqual(records, [
    {
      stockDate: "2026-10-06",
      publishedDate: "2026-10-10",
      source: "DCCEEW MSO weekly data workbook",
      fuels: {
        gasoline: { volumeML: 1823, msoRequiredML: 1106, daysCover: 43 },
        kerosene: { volumeML: 811, msoRequiredML: 677, daysCover: 30 },
        diesel: { volumeML: 2871, msoRequiredML: 2827, daysCover: 31 },
      },
    },
  ]);
});

test("joins only dates present on all three fuel sheets", () => {
  const workbook = workbookFor(new Date("2026-10-05T13:00:00Z"));
  workbook.Sheets.Gasoline.push([new Date("2026-10-12T13:00:00Z"), 1106, 885, 1730, 41]);
  assert.equal(parseMsoWorkbook(workbook, fakeXlsx).length, 1);
});

test("backfills new weeks without rewriting older history or existing publication metadata", () => {
  const existing = [{ stockDate: "2026-09-29", publishedDate: "2026-10-04", source: "Power BI", fuels: {} }];
  const workbookRecords = [
    { stockDate: "2026-09-22", publishedDate: "2026-09-26", source: "Workbook", fuels: { old: true } },
    { stockDate: "2026-09-29", publishedDate: "2026-10-03", source: "Workbook", fuels: { corrected: true } },
    { stockDate: "2026-10-06", publishedDate: "2026-10-10", source: "Workbook", fuels: { new: true } },
  ];

  assert.deepEqual(mergeMsoRecords(existing, workbookRecords, "2026-09-29"), [
    { stockDate: "2026-09-29", publishedDate: "2026-10-04", source: "Power BI", fuels: { corrected: true } },
    { stockDate: "2026-10-06", publishedDate: "2026-10-10", source: "Workbook", fuels: { new: true } },
  ]);
});

test("uses a newer Power BI observation after merging workbook history", () => {
  const existing = [{ stockDate: "2026-11-24", publishedDate: "2026-11-28", source: "Existing", fuels: {} }];
  const workbookRecords = [
    { stockDate: "2026-12-01", publishedDate: "2026-12-05", source: "Workbook", fuels: { workbook: true } },
  ];
  const powerBiRecord = {
    stockDate: "2026-12-08",
    publishedDate: "2026-12-12",
    source: "Power BI",
    fuels: { powerBi: true },
  };

  const result = mergeFreshestMsoSources(existing, workbookRecords, powerBiRecord);
  assert.equal(result.freshestSource, "powerBi");
  assert.deepEqual(result.records.map((record) => record.stockDate), ["2026-11-24", "2026-12-01", "2026-12-08"]);
});

test("prefers the workbook when it is as recent as or newer than Power BI", () => {
  const existing = [{ stockDate: "2026-11-24", publishedDate: "2026-11-28", source: "Existing", fuels: {} }];
  const workbookRecords = [
    { stockDate: "2026-12-08", publishedDate: "2026-12-12", source: "Workbook", fuels: { workbook: true } },
  ];
  const powerBiRecord = {
    stockDate: "2026-12-08",
    publishedDate: "2026-12-12",
    source: "Power BI",
    fuels: { powerBi: true },
  };

  const result = mergeFreshestMsoSources(existing, workbookRecords, powerBiRecord);
  assert.equal(result.freshestSource, "workbook");
  assert.deepEqual(result.records.at(-1), workbookRecords[0]);
});
