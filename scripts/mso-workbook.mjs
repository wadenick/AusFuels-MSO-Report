const FUEL_SHEETS = {
  gasoline: "Gasoline",
  kerosene: "Kerosene",
  diesel: "Diesel",
};

const SOURCE = "DCCEEW MSO weekly data workbook";

function dateToSydneyIso(value) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) return null;

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(value);
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function publishedDateFor(stockDate) {
  const date = new Date(`${stockDate}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 4);
  return date.toISOString().slice(0, 10);
}

function findColumn(header, predicate, description, sheetName) {
  const index = header.findIndex((cell) => predicate(String(cell ?? "").trim().toLowerCase()));
  if (index < 0) throw new Error(`${sheetName} sheet did not include a ${description} column.`);
  return index;
}

export function parseFuelSheetRows(rows, sheetName) {
  const header = rows[0] ?? [];
  const dateIndex = findColumn(header, (value) => value === "obligation date", "date", sheetName);
  const requiredIndex = findColumn(
    header,
    (value) => value.includes("stocks required under mso (ml)") && !value.includes("after"),
    "required stocks",
    sheetName,
  );
  const volumeIndex = findColumn(header, (value) => value.startsWith("stock held under mso (ml)"), "stocks held", sheetName);
  const daysIndex = findColumn(header, (value) => value.includes("days equivalent"), "days equivalent", sheetName);

  return new Map(
    rows
      .slice(1)
      .map((row) => {
        const stockDate = dateToSydneyIso(row[dateIndex]);
        const msoRequiredML = Number(row[requiredIndex]);
        const volumeML = Number(row[volumeIndex]);
        const daysCover = Number(row[daysIndex]);
        return [stockDate, { volumeML, msoRequiredML, daysCover }];
      })
      .filter(
        ([date, values]) =>
          date && Number.isFinite(values.volumeML) && Number.isFinite(values.msoRequiredML) && Number.isFinite(values.daysCover),
      ),
  );
}

export function parseMsoWorkbook(workbook, xlsx) {
  const fuels = Object.fromEntries(
    Object.entries(FUEL_SHEETS).map(([fuel, sheetName]) => {
      const sheet = workbook.Sheets[sheetName];
      if (!sheet) throw new Error(`DCCEEW workbook did not include the ${sheetName} sheet.`);
      const rows = xlsx.utils.sheet_to_json(sheet, { header: 1, raw: true });
      return [fuel, parseFuelSheetRows(rows, sheetName)];
    }),
  );

  const dates = [...fuels.gasoline.keys()]
    .filter((date) => fuels.kerosene.has(date) && fuels.diesel.has(date))
    .sort();

  if (!dates.length) throw new Error("DCCEEW workbook did not contain any complete weekly fuel records.");

  return dates.map((stockDate) => ({
    stockDate,
    publishedDate: publishedDateFor(stockDate),
    source: SOURCE,
    fuels: {
      gasoline: fuels.gasoline.get(stockDate),
      kerosene: fuels.kerosene.get(stockDate),
      diesel: fuels.diesel.get(stockDate),
    },
  }));
}

export function mergeMsoRecords(existingRecords, workbookRecords, fromDate) {
  const merged = new Map(existingRecords.map((record) => [record.stockDate, record]));

  for (const record of workbookRecords) {
    if (record.stockDate < fromDate) continue;
    const existing = merged.get(record.stockDate);
    merged.set(record.stockDate, existing ? { ...record, publishedDate: existing.publishedDate, source: existing.source } : record);
  }

  return [...merged.values()].sort((a, b) => a.stockDate.localeCompare(b.stockDate));
}

export function mergeFreshestMsoSources(existingRecords, workbookRecords = [], powerBiRecord = null) {
  const localLatest = existingRecords.at(-1)?.stockDate ?? "0000-00-00";
  const workbookLatest = workbookRecords.at(-1)?.stockDate ?? null;
  const powerBiLatest = powerBiRecord?.stockDate ?? null;
  let records = workbookRecords.length
    ? mergeMsoRecords(existingRecords, workbookRecords, localLatest)
    : [...existingRecords];

  if (powerBiRecord && (!workbookLatest || powerBiRecord.stockDate > workbookLatest)) {
    records = mergeMsoRecords(records, [powerBiRecord], powerBiRecord.stockDate);
  }

  return {
    records,
    workbookLatest,
    powerBiLatest,
    freshestSource:
      powerBiLatest && (!workbookLatest || powerBiLatest > workbookLatest)
        ? "powerBi"
        : workbookLatest
          ? "workbook"
          : null,
  };
}
