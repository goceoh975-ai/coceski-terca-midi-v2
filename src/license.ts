import { AppLang } from './utils/i18n';

export const VALID_LICENSES: readonly string[] = [
  'COCESKI-TERCA-7K4P-9X2M',
  'COCESKI-TERCA-A1B2-C3D4',
  'COCESKI-TERCA-M9Q2-K7R5',
  'COCESKI-TERCA-P4T8-N2V6',
  'COCESKI-TERCA-Z3X7-W8Y1',
  'COCESKI-TERCA-H6J2-D9F4',
  'COCESKI-TERCA-K8L3-M5N7',
  'COCESKI-TERCA-Q2W9-E4R6',
  'COCESKI-TERCA-T5Y8-U1I3',
  'COCESKI-TERCA-B7N4-V6C9',
  'COCESKI-TERCA-G1H5-J8K2',
  'COCESKI-TERCA-S3D6-F9G4',
  'COCESKI-TERCA-L8K1-P3M7',
  'COCESKI-TERCA-V9B2-N6X8',
  'COCESKI-TERCA-C4V7-B1N3',
  'COCESKI-TERCA-F2G9-H5J1',
  'COCESKI-TERCA-R6T3-Y8U2',
  'COCESKI-TERCA-D9S4-A7P1',
  'COCESKI-TERCA-N3M8-K2J6',
  'COCESKI-TERCA-X5Z1-Q4W9',
  'COCESKI-TERCA-J7K9-L2M4',
  'COCESKI-TERCA-W3E6-R8T1',
  'COCESKI-TERCA-Y9U4-I6O2',
  'COCESKI-TERCA-P1A5-S7D3',
  'COCESKI-TERCA-F8G2-H9J5',
  'COCESKI-TERCA-K4L7-N1B6',
  'COCESKI-TERCA-Q9W2-E5R8',
  'COCESKI-TERCA-T1Y6-U3I9',
  'COCESKI-TERCA-V4B8-N7C2',
  'COCESKI-TERCA-H3J6-K9L1',
];

export const LICENSE_WARNINGS: Record<AppLang, string> = {
  mk: '⚠️ VAŽNO: Eden kod e samo za EDED ured! Ako go spodelis kodot so drug, kodot ke bide blokiran i ke moras da kupis nov. Licencata e licna - samo za tebe.',
  sr: '⚠️ VAŽNO: Jedan kod je samo za JEDAN uređaj! Ako podeliš kod sa drugim, kod će biti blokiran i moraćeš da kupiš novi. Licenca je lična - samo za tebe.',
  en: '⚠️ IMPORTANT: One code is for ONE device only! If you share your code with someone else, the code will be blocked and you will need to buy a new one. License is personal - only for you.',
};

export const LICENSE_TEXTS: Record<
  AppLang,
  {
    title: string;
    sectionTitle: string;
    placeholder: string;
    activateBtn: string;
    invalidCode: string;
    activeLabel: string;
    deactivateBtn: string;
    deleteBtn: string;
    confirmQuestion: string;
    confirmYes: string;
    confirmNo: string;
    deactivatedMsg: string;
  }
> = {
  mk: {
    title: 'Aktivacija na licenca',
    sectionTitle: 'Licenca',
    placeholder: 'Vnesi licencen kod (pr. COCESKI-TERCA-XXXX-XXXX)',
    activateBtn: 'Aktiviraj',
    invalidCode: 'Nevaliden kod',
    activeLabel: 'Aktivna licenca',
    deactivateBtn: 'Deaktiviraj License',
    deleteBtn: 'Izbrisi License',
    confirmQuestion: 'Dali si siguren?',
    confirmYes: 'Da',
    confirmNo: 'Ne',
    deactivatedMsg: 'Licencata e deaktivirana',
  },
  sr: {
    title: 'Aktivacija licence',
    sectionTitle: 'Licenca',
    placeholder: 'Unesi licencni kod (npr. COCESKI-TERCA-XXXX-XXXX)',
    activateBtn: 'Aktiviraj',
    invalidCode: 'Nevažeći kod',
    activeLabel: 'Aktivna licenca',
    deactivateBtn: 'Deaktiviraj Licencu',
    deleteBtn: 'Obriši Licencu',
    confirmQuestion: 'Da li si siguran?',
    confirmYes: 'Da',
    confirmNo: 'Ne',
    deactivatedMsg: 'Licenca je deaktivirana',
  },
  en: {
    title: 'License Activation',
    sectionTitle: 'License',
    placeholder: 'Enter license code (e.g. COCESKI-TERCA-XXXX-XXXX)',
    activateBtn: 'Activate',
    invalidCode: 'Invalid code',
    activeLabel: 'Active license',
    deactivateBtn: 'Deactivate License',
    deleteBtn: 'Delete License',
    confirmQuestion: 'Are you sure?',
    confirmYes: 'Yes',
    confirmNo: 'No',
    deactivatedMsg: 'License deactivated',
  },
};

const LICENSE_STORAGE_KEY = 'coceski-terca-license-v1';
const TERCA_LICENSE_KEY = 'terca-license';
const TERCA_DEVICE_ID_KEY = 'terca-deviceId';

export function loadSavedLicense(): string | null {
  try {
    const saved = localStorage.getItem(LICENSE_STORAGE_KEY) || localStorage.getItem(TERCA_LICENSE_KEY);
    if (!saved) return null;
    const normalized = saved.trim().toUpperCase();
    return VALID_LICENSES.includes(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

export function activateLicenseCode(rawInput: string): string | null {
  const normalized = rawInput.trim().toUpperCase();
  if (!VALID_LICENSES.includes(normalized)) {
    return null;
  }
  try {
    localStorage.setItem(LICENSE_STORAGE_KEY, normalized);
    localStorage.setItem(TERCA_LICENSE_KEY, normalized);
  } catch {
    // ignore storage quota errors
  }
  return normalized;
}

export function deactivateLicense(): void {
  try {
    localStorage.removeItem(LICENSE_STORAGE_KEY);
    localStorage.removeItem(TERCA_LICENSE_KEY);
    localStorage.removeItem(TERCA_DEVICE_ID_KEY);
  } catch {
    // ignore storage errors
  }
}
