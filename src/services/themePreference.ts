export type ThemePreference='system'|'light'|'dark';
export function readThemePreference():ThemePreference{
  try{const value=localStorage.getItem('paksap-theme');if(value==='light'||value==='dark'||value==='system')return value;}catch{/* Private browser mode. */}
  return 'system';
}
export function persistThemePreference(value:ThemePreference){try{localStorage.setItem('paksap-theme',value);}catch{/* Preference remains in memory. */}}
