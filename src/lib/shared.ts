import { native } from '../phone/native';

/** Text or a CSV shared to this app from Android's share sheet. Handed out once. */
export const takeShared = async (): Promise<string | null> => native?.shared() || null;
