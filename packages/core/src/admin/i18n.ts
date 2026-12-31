/**
 * @module admin/i18n.ts
 * @description Admin interface languages (task 81): a small own helper, no new package.
 * English is the source; Gujarati and Hindi are drafts until a native speaker reads them.
 * Missing keys fall back to English. The choice is kept per browser for now
 * (localStorage); screens move over one at a time, starting with sign-in.
 */
import { useEffect, useState } from 'react';

export const ADMIN_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'gu', label: 'ગુજરાતી' },
  { code: 'hi', label: 'हिन्दी' },
] as const;

export type AdminLanguage = (typeof ADMIN_LANGUAGES)[number]['code'];

const STORAGE_KEY = 'mayo-admin-language';

const en = {
  'login.subtitle': 'Sign in to manage {site}',
  'login.emailOrUsername': 'Email or Username',
  'login.password': 'Password',
  'login.signIn': 'Sign in',
  'login.signingIn': 'Signing in...',
  'login.forgotPassword': 'Forgot password?',
  'login.passkey': 'Sign in with Passkey',
  'login.recoveryCode': 'Recovery code',
  'login.authCode': 'Authentication code',
  'login.recoveryHelp': 'Enter one of the recovery codes you saved when you turned on two-factor login. Each code works once.',
  'login.authHelp': 'Enter the 6-digit code from your authenticator app.',
  'login.useAuthenticator': 'Use the authenticator app instead',
  'login.useRecovery': 'No phone? Use a recovery code',
  'login.language': 'Language',
  'common.dashboard': 'Dashboard',
  'common.posts': 'Posts',
  'common.pages': 'Pages',
  'common.media': 'Media',
  'common.comments': 'Comments',
  'common.users': 'Users',
  'common.settings': 'Settings',
  'common.signOut': 'Sign Out',
  'common.search': 'Search',
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.delete': 'Delete',
  'common.loading': 'Loading',
} as const;

export type AdminMessageKey = keyof typeof en;

// Draft translations: a native speaker should read these before they are called finished.
const gu: Partial<Record<AdminMessageKey, string>> = {
  'login.subtitle': '{site} સંભાળવા માટે સાઇન ઇન કરો',
  'login.emailOrUsername': 'ઇમેઇલ અથવા વપરાશકર્તા નામ',
  'login.password': 'પાસવર્ડ',
  'login.signIn': 'સાઇન ઇન કરો',
  'login.signingIn': 'સાઇન ઇન થઈ રહ્યું છે...',
  'login.forgotPassword': 'પાસવર્ડ ભૂલી ગયા?',
  'login.passkey': 'પાસકી વડે સાઇન ઇન કરો',
  'login.recoveryCode': 'રિકવરી કોડ',
  'login.authCode': 'પ્રમાણીકરણ કોડ',
  'login.recoveryHelp': 'બે-પગલાં લોગિન ચાલુ કરતી વખતે સાચવેલા રિકવરી કોડમાંથી એક નાખો. દરેક કોડ એક જ વાર ચાલે છે.',
  'login.authHelp': 'તમારી પ્રમાણીકરણ એપનો 6 અંકનો કોડ નાખો.',
  'login.useAuthenticator': 'તેના બદલે પ્રમાણીકરણ એપ વાપરો',
  'login.useRecovery': 'ફોન નથી? રિકવરી કોડ વાપરો',
  'login.language': 'ભાષા',
  'common.dashboard': 'ડેશબોર્ડ',
  'common.posts': 'પોસ્ટ્સ',
  'common.pages': 'પેજ',
  'common.media': 'મીડિયા',
  'common.comments': 'ટિપ્પણીઓ',
  'common.users': 'વપરાશકર્તાઓ',
  'common.settings': 'સેટિંગ્સ',
  'common.signOut': 'સાઇન આઉટ',
  'common.search': 'શોધો',
  'common.save': 'સાચવો',
  'common.cancel': 'રદ કરો',
  'common.delete': 'કાઢી નાખો',
  'common.loading': 'લોડ થઈ રહ્યું છે',
};

const hi: Partial<Record<AdminMessageKey, string>> = {
  'login.subtitle': '{site} संभालने के लिए साइन इन करें',
  'login.emailOrUsername': 'ईमेल या उपयोगकर्ता नाम',
  'login.password': 'पासवर्ड',
  'login.signIn': 'साइन इन करें',
  'login.signingIn': 'साइन इन हो रहा है...',
  'login.forgotPassword': 'पासवर्ड भूल गए?',
  'login.passkey': 'पासकी से साइन इन करें',
  'login.recoveryCode': 'रिकवरी कोड',
  'login.authCode': 'प्रमाणीकरण कोड',
  'login.recoveryHelp': 'दो-चरण लॉगिन चालू करते समय सहेजे गए रिकवरी कोडों में से एक डालें। हर कोड एक ही बार चलता है।',
  'login.authHelp': 'अपने प्रमाणीकरण ऐप का 6 अंकों का कोड डालें।',
  'login.useAuthenticator': 'इसके बजाय प्रमाणीकरण ऐप इस्तेमाल करें',
  'login.useRecovery': 'फ़ोन नहीं है? रिकवरी कोड इस्तेमाल करें',
  'login.language': 'भाषा',
  'common.dashboard': 'डैशबोर्ड',
  'common.posts': 'पोस्ट',
  'common.pages': 'पेज',
  'common.media': 'मीडिया',
  'common.comments': 'टिप्पणियाँ',
  'common.users': 'उपयोगकर्ता',
  'common.settings': 'सेटिंग्स',
  'common.signOut': 'साइन आउट',
  'common.search': 'खोजें',
  'common.save': 'सहेजें',
  'common.cancel': 'रद्द करें',
  'common.delete': 'हटाएँ',
  'common.loading': 'लोड हो रहा है',
};

const DICTIONARIES: Record<AdminLanguage, Partial<Record<AdminMessageKey, string>>> = { en, gu, hi };

export function isAdminLanguage(code: string): code is AdminLanguage {
  return ADMIN_LANGUAGES.some((l) => l.code === code);
}

/** Translates one key; unknown languages and missing keys fall back to English. */
export function translate(
  language: string,
  key: AdminMessageKey,
  vars: Record<string, string> = {},
): string {
  const dict = isAdminLanguage(language) ? DICTIONARIES[language] : en;
  const template = dict[key] ?? en[key];
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole);
}

function initialLanguage(): AdminLanguage {
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    if (saved && isAdminLanguage(saved)) return saved;
    const browser = (window.navigator.language ?? '').toLowerCase().split('-')[0] ?? '';
    if (isAdminLanguage(browser)) return browser;
  } catch {
    // Storage can be unavailable (private mode); English is a safe start.
  }
  return 'en';
}

/** The admin language for this browser, with a setter that remembers the choice. */
export function useAdminLanguage(): [AdminLanguage, (next: AdminLanguage) => void] {
  const [language, setLanguage] = useState<AdminLanguage>('en');
  useEffect(() => {
    setLanguage(initialLanguage());
  }, []);
  const choose = (next: AdminLanguage) => {
    setLanguage(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // The choice still applies for this visit.
    }
  };
  return [language, choose];
}
