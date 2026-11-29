export interface GoogleProfile {
  googleId: string;
  email: string | null;
  emailVerified?: boolean;
  fullName: string;
  avatar: string | null;
}
