/** DESIGN MODE ONLY: stand-ins for firebase/app, firebase/app-check and firebase/remote-config. */
export type FirebaseApp = { name: string };
export const initializeApp = (): FirebaseApp => ({ name: "design" });

export type AppCheck = object;
export class CustomProvider {
  constructor(_o: unknown) {}
}
export class ReCaptchaEnterpriseProvider {
  constructor(_k: string) {}
}
export const initializeAppCheck = (): AppCheck => ({});

export type RemoteConfig = { settings: Record<string, unknown>; defaultConfig: Record<string, string> };
export const getRemoteConfig = (): RemoteConfig => ({ settings: {}, defaultConfig: {} });
export const fetchAndActivate = async () => true;
export const getValue = (rc: RemoteConfig, key: string) => ({ asString: () => String(rc.defaultConfig[key] ?? "") });
