export interface ThemeProperties {
  label: string;
  '--background': string;
  '--text-color': string;
  '--dark-text': string;
  '--highlight': string;
  '--highlight-text': string;
  '--button-background': string;
  '--button-color': string;
  '--header-text': string;
  '--header-highlight': string;
  '--header-text-active': string;
  '--header-highlight-active': string;
  /** Created rows in the transaction history: green in dark, pink in light */
  '--claimed-color': string;
  /** The scrollbars' thumb and track: lime on pink in dark, pink on lime in light */
  '--scrollbar-thumb': string;
  '--scrollbar-track': string;
};

export interface ThemeStyles {
  dark: ThemeProperties;
  light: ThemeProperties;
};

export type Theme = keyof ThemeStyles | 'initial';
