import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

// Namespaces map 1:1 to feature areas (roughly: a page or a tightly-coupled
// group of pages/components). Each has an `en` and `pt` (Brazilian
// Portuguese) resource file under `./locales/<lang>/<namespace>.json`.
import enCommon from './locales/en/common.json';
import enAuth from './locales/en/auth.json';
import enShell from './locales/en/shell.json';
import enDashboard from './locales/en/dashboard.json';
import enProducts from './locales/en/products.json';
import enProductDialogs from './locales/en/productDialogs.json';
import enDiagrams from './locales/en/diagrams.json';
import enDiagramEditorCore from './locales/en/diagramEditorCore.json';
import enDiagramEditorTools from './locales/en/diagramEditorTools.json';
import enImportDrawio from './locales/en/importDrawio.json';
import enDiagramCollab from './locales/en/diagramCollab.json';
import enThreats from './locales/en/threats.json';
import enMitigationsRisk from './locales/en/mitigationsRisk.json';
import enKnowledge from './locales/en/knowledge.json';
import enDataAssets from './locales/en/dataAssets.json';
import enAiChat from './locales/en/aiChat.json';
import enSettings from './locales/en/settings.json';
import enUserManagement from './locales/en/userManagement.json';
import enProfile from './locales/en/profile.json';
import enMisc from './locales/en/misc.json';

import ptCommon from './locales/pt/common.json';
import ptAuth from './locales/pt/auth.json';
import ptShell from './locales/pt/shell.json';
import ptDashboard from './locales/pt/dashboard.json';
import ptProducts from './locales/pt/products.json';
import ptProductDialogs from './locales/pt/productDialogs.json';
import ptDiagrams from './locales/pt/diagrams.json';
import ptDiagramEditorCore from './locales/pt/diagramEditorCore.json';
import ptDiagramEditorTools from './locales/pt/diagramEditorTools.json';
import ptImportDrawio from './locales/pt/importDrawio.json';
import ptDiagramCollab from './locales/pt/diagramCollab.json';
import ptThreats from './locales/pt/threats.json';
import ptMitigationsRisk from './locales/pt/mitigationsRisk.json';
import ptKnowledge from './locales/pt/knowledge.json';
import ptDataAssets from './locales/pt/dataAssets.json';
import ptAiChat from './locales/pt/aiChat.json';
import ptSettings from './locales/pt/settings.json';
import ptUserManagement from './locales/pt/userManagement.json';
import ptProfile from './locales/pt/profile.json';
import ptMisc from './locales/pt/misc.json';

export const SUPPORTED_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'pt', label: 'Português (Brasil)' },
] as const;

export type SupportedLanguage = (typeof SUPPORTED_LANGUAGES)[number]['code'];

/** Key used for the pre-login (no user profile yet) language preference. */
export const LANGUAGE_STORAGE_KEY = 'salvathreat_language';

const NAMESPACES = [
  'common', 'auth', 'shell', 'dashboard', 'products', 'productDialogs',
  'diagrams', 'diagramEditorCore', 'diagramEditorTools', 'importDrawio',
  'diagramCollab', 'threats', 'mitigationsRisk', 'knowledge', 'dataAssets', 'aiChat',
  'settings', 'userManagement', 'profile', 'misc',
] as const;

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: {
        common: enCommon,
        auth: enAuth,
        shell: enShell,
        dashboard: enDashboard,
        products: enProducts,
        productDialogs: enProductDialogs,
        diagrams: enDiagrams,
        diagramEditorCore: enDiagramEditorCore,
        diagramEditorTools: enDiagramEditorTools,
        importDrawio: enImportDrawio,
        diagramCollab: enDiagramCollab,
        threats: enThreats,
        mitigationsRisk: enMitigationsRisk,
        knowledge: enKnowledge,
        dataAssets: enDataAssets,
        aiChat: enAiChat,
        settings: enSettings,
        userManagement: enUserManagement,
        profile: enProfile,
        misc: enMisc,
      },
      pt: {
        common: ptCommon,
        auth: ptAuth,
        shell: ptShell,
        dashboard: ptDashboard,
        products: ptProducts,
        productDialogs: ptProductDialogs,
        diagrams: ptDiagrams,
        diagramEditorCore: ptDiagramEditorCore,
        diagramEditorTools: ptDiagramEditorTools,
        importDrawio: ptImportDrawio,
        diagramCollab: ptDiagramCollab,
        threats: ptThreats,
        mitigationsRisk: ptMitigationsRisk,
        knowledge: ptKnowledge,
        dataAssets: ptDataAssets,
        aiChat: ptAiChat,
        settings: ptSettings,
        userManagement: ptUserManagement,
        profile: ptProfile,
        misc: ptMisc,
      },
    },
    ns: [...NAMESPACES],
    defaultNS: 'common',
    fallbackLng: 'en',
    supportedLngs: ['en', 'pt'],
    interpolation: { escapeValue: false }, // React already escapes
    detection: {
      // Checked in order: an explicit choice saved locally (updated on
      // login from the user's DB `locale`, and on manual switch), then the
      // browser's own language, then the `fallbackLng` above.
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
      caches: ['localStorage'],
    },
  });

export default i18n;
