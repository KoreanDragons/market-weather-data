/**
 * 한국 시간(UTC+9) 날짜 계산. 기기의 시간대와 상관없이 같은 답이 나와야 해서
 * Date 의 현지 시각 함수를 쓰지 않고 UTC 로만 다룬다. 날짜는 'YYYY-MM-DD' 문자열(Day)이다.
 */
export type Day = string;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** 'YYYY-MM-DD' 이고 실제로 있는 날짜인지 */
export function isDay(value: unknown): value is Day {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 그 날짜 0시(UTC 기준 자정)의 ms. 날짜끼리 더하고 빼는 데만 쓴다 */
function dayToUtc(day: Day): number {
  const [y, m, d] = day.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function utcToDay(ms: number): Day {
  const date = new Date(ms);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** 지금 한국은 며칠인가 */
export function kstDay(nowMs: number): Day {
  return utcToDay(nowMs + KST_OFFSET_MS);
}

export function addDays(day: Day, count: number): Day {
  return utcToDay(dayToUtc(day) + count * DAY_MS);
}

/** 0=일요일 … 6=토요일 */
export function weekday(day: Day): number {
  return new Date(dayToUtc(day)).getUTCDay();
}

export function isWeekend(day: Day): boolean {
  const w = weekday(day);
  return w === 0 || w === 6;
}

/** 그 날짜의 한국 시간 hour:minute 이 실제로 몇 ms 인가 */
export function kstTimeMs(day: Day, hour: number, minute = 0): number {
  return dayToUtc(day) + hour * 60 * 60 * 1000 + minute * 60 * 1000 - KST_OFFSET_MS;
}

/** 장이 열리는 시각(오전 9시). 이때 찍기를 마감한다 */
export function marketOpenMs(day: Day): number {
  return kstTimeMs(day, 9);
}

/** 그 날짜 이전(포함)의 마지막 평일 */
export function lastWeekdayOnOrBefore(day: Day): Day {
  let cursor = day;
  while (isWeekend(cursor)) cursor = addDays(cursor, -1);
  return cursor;
}

/**
 * 그 장의 예보가 올라올 것으로 보는 시각. 개장 전 마지막 미국 세션이 끝난 다음 날 아침 6시 40분이다.
 * 화요일~금요일 장은 그날 아침, 월요일 장은 토요일 아침이다.
 */
export function forecastDueMs(target: Day): number {
  return kstTimeMs(addDays(lastWeekdayOnOrBefore(addDays(target, -1)), 1), 6, 40);
}

/** '12월 9일 수요일' */
export function dayLabel(day: Day): string {
  const [, m, d] = day.split('-').map(Number);
  return `${m}월 ${d}일 ${WEEKDAYS[weekday(day)]}요일`;
}

/** '12/9 (수)' */
export function shortDayLabel(day: Day): string {
  const [, m, d] = day.split('-').map(Number);
  return `${m}/${d} (${WEEKDAYS[weekday(day)]})`;
}
