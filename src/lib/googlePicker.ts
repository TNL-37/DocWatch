import { supabase } from './supabase';

export interface PickedDriveFile {
  id: string;
  name: string;
  mimeType: string;
}

const SUPPORTED_PICKER_MIMES = [
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
].join(',');

interface GooglePickerGlobal {
  api?: {
    load: (name: string, callback: () => void) => void;
  };
  picker?: {
    Action: { PICKED: string; CANCEL: string };
    Feature: { NAV_HIDDEN: string; SUPPORT_DRIVES: string };
    ViewId: { DOCS: string };
    DocsView: new (viewId: string) => {
      setIncludeFolders: (v: boolean) => unknown;
      setMimeTypes: (m: string) => unknown;
    };
    PickerBuilder: new () => {
      setOAuthToken: (t: string) => unknown;
      setDeveloperKey: (k: string) => unknown;
      setAppId: (id: string) => unknown;
      enableFeature: (f: string) => unknown;
      addView: (v: unknown) => unknown;
      setCallback: (cb: (data: PickerCallbackData) => void) => unknown;
      build: () => { setVisible: (v: boolean) => void };
    };
  };
}

interface PickerCallbackData {
  action: string;
  docs?: Array<{ id?: string; name?: string; mimeType?: string }>;
}

let gapiLoadPromise: Promise<void> | null = null;

function loadGooglePickerScript(): Promise<void> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Google Picker is only available in the browser.'));
  }
  const win = window as unknown as { gapi?: GooglePickerGlobal['api']; google?: { picker?: GooglePickerGlobal['picker'] } };
  if (win.google?.picker) {
    return Promise.resolve();
  }
  if (gapiLoadPromise) {
    return gapiLoadPromise;
  }

  gapiLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[data-google-picker="1"]');
    if (existing) {
      existing.addEventListener('load', () => {
        const gapi = (window as unknown as { gapi?: GooglePickerGlobal['api'] }).gapi;
        if (!gapi) {
          reject(new Error('Google API loader failed to initialize.'));
          return;
        }
        gapi.load('picker', () => resolve());
      });
      existing.addEventListener('error', () => reject(new Error('Failed to load Google Picker script.')));
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://apis.google.com/js/api.js';
    script.async = true;
    script.defer = true;
    script.dataset.googlePicker = '1';
    script.onload = () => {
      const gapi = (window as unknown as { gapi?: GooglePickerGlobal['api'] }).gapi;
      if (!gapi) {
        reject(new Error('Google API loader failed to initialize.'));
        return;
      }
      gapi.load('picker', () => resolve());
    };
    script.onerror = () => reject(new Error('Failed to load Google Picker script.'));
    document.head.appendChild(script);
  });

  return gapiLoadPromise;
}

export async function openGoogleDrivePicker(): Promise<PickedDriveFile | null> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }

  const { data, error } = await supabase.functions.invoke('google-picker-token', {
    body: {}
  });
  if (error || !data || typeof data !== 'object' || !('accessToken' in data)) {
    throw new Error(error?.message || 'Could not obtain a Google Picker token.');
  }

  const accessToken = String((data as { accessToken?: unknown }).accessToken ?? '').trim();
  const appId =
    typeof (data as { appId?: unknown }).appId === 'string'
      ? (data as { appId: string }).appId.trim()
      : '';
  const developerKey = String(import.meta.env.VITE_GOOGLE_API_KEY ?? '').trim();

  if (!accessToken) {
    throw new Error('Missing Google access token. Please reconnect Google Drive.');
  }

  await loadGooglePickerScript();
  const pickerApi = (window as unknown as { google?: { picker?: GooglePickerGlobal['picker'] } }).google?.picker;
  if (!pickerApi) {
    throw new Error('Google Picker API did not initialize.');
  }

  return new Promise<PickedDriveFile | null>((resolve) => {
    const view = new pickerApi.DocsView(pickerApi.ViewId.DOCS);
    view.setIncludeFolders(false);
    view.setMimeTypes(SUPPORTED_PICKER_MIMES);

    const builder = new pickerApi.PickerBuilder();
    builder.setOAuthToken(accessToken);
    if (developerKey) {
      builder.setDeveloperKey(developerKey);
    }
    if (appId) {
      builder.setAppId(appId);
    }
    builder.enableFeature(pickerApi.Feature.SUPPORT_DRIVES);
    builder.addView(view);
    builder.setCallback((cbData: PickerCallbackData) => {
      if (cbData.action === pickerApi.Action.PICKED && Array.isArray(cbData.docs) && cbData.docs[0]?.id) {
        const doc = cbData.docs[0];
        resolve({
          id: doc.id as string,
          name: doc.name ?? 'Google Drive File',
          mimeType: doc.mimeType ?? 'application/octet-stream'
        });
        return;
      }
      if (cbData.action === pickerApi.Action.CANCEL) {
        resolve(null);
      }
    });

    builder.build().setVisible(true);
  });
}
