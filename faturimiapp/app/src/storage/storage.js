import AsyncStorage from '@react-native-async-storage/async-storage';

const KEYS = {
  COMPANY_PROFILE: '@nextinvoice/companyProfile',
  SETTINGS: '@nextinvoice/settings',
  INVOICES: '@nextinvoice/invoices',
  OBLIGATIONS: '@nextinvoice/obligations',
  PLAN: '@nextinvoice/plan',
  CLIENTS: '@nextinvoice/clients',
  ITEMS: '@nextinvoice/items',
  AUTH_TOKEN: '@nextinvoice/authToken',
  AUTH_USER: '@nextinvoice/authUser',
  SYNC_QUEUE: '@nextinvoice/syncQueue',
  SYNC_STATE: '@nextinvoice/syncState',
  MIGRATED_USER_ID: '@nextinvoice/migratedUserId',
  ROLE: '@nextinvoice/role',
  NUMBERS: '@nextinvoice/numbers',
};

async function getJson(key, fallback) {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    console.warn(`[storage] failed to read ${key}`, err);
    return fallback;
  }
}

async function setJson(key, value) {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn(`[storage] failed to write ${key}`, err);
  }
}

export { KEYS, getJson, setJson };
