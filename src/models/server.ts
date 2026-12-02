import type MumbleSync from "../sync.js";

export default class Server {
  declare sync: MumbleSync;

  constructor(sync: MumbleSync) {
    Object.defineProperty(this, "sync", { value: sync, enumerable: false });
  }

  /** Gets the server's state: id, running, users, uptime, log length and version */
  async getInfo() {
    return await this.sync.api.getServer();
  }

  /** Gets the users and channels in tree form */
  async getTree() {
    return await this.sync.api.getTree();
  }

  /** Sets the super user password */
  async setSuperuserPassword(password: string) {
    await this.sync.api.setSuperuserPassword(password);
  }

  /** Gets the server MOTD, aka the "welcome text" */
  async getMotd() {
    return await this.sync.api.getConfKey("welcometext");
  }

  /**
   * Sets the server MOTD, aka the "welcome text"
   * @param motd The new MOTD
   * @param sendNewMotd should send the new MOTD to everyone connected
   */
  async setMotd(motd: string, sendNewMotd = false) {
    await this.sync.api.setConfKey("welcometext", motd);
    if (sendNewMotd) {
      const sessionids = [...this.sync.users.values()].map((user) => user.session);
      if (sessionids.length > 0) await this.sync.api.sendWelcomeMessage(sessionids);
    }
  }
}
