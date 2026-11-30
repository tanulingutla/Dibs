/** DESIGN MODE ONLY: firebase/functions stand-in. */
export const getFunctions = () => ({});
export const httpsCallable = () => async () => ({ data: { sentTo: "alex.rivera@example.com", jobs: 2, resumes: 2 } });
