import type MumbleSync from "./sync.js";

export interface AuthUser {
  id: number;
  username: string;
  password: string | null;
  roles: string[];
  displayName: string;
}

/** The users the gateway authenticates Mumble logins against. */
export default class MumbleAuth {
  declare sync: MumbleSync;

  constructor(sync: MumbleSync) {
    Object.defineProperty(this, "sync", { value: sync, enumerable: false });
  }

  /** Gets the auth users */
  async getUsers() {
    return await this.sync.api.getAuthUsers();
  }

  /** Inserts or replaces users by username; others are left alone */
  async updateUsers(users: AuthUser[]) {
    await this.sync.api.updateAuthUser(users);
  }

  /** Deletes one user, by username */
  async deleteUser(user: Pick<AuthUser, "username">) {
    await this.sync.api.deleteAuthUser(user);
  }

  /** Deletes all users */
  async flushCache() {
    await this.sync.api.flushAuthCache();
  }
}
