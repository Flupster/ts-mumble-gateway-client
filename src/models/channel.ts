import type MumbleSync from "../sync.js";
import type { MumbleChannel } from "../types.js";
import type User from "./user.js";

interface Channel extends MumbleChannel {}

class Channel {
  declare sync: MumbleSync;

  constructor(data: MumbleChannel, sync: MumbleSync) {
    Object.defineProperty(this, "sync", { value: sync, enumerable: false });
    Object.assign(this, data);
  }

  /** The parent channel, if any */
  getParent() {
    return this.sync.channels.get(this.parent);
  }

  /** Users currently in this channel */
  getUsers() {
    return [...this.sync.sessions.values()].filter((user) => user.channel === this.id);
  }

  async setName(name: string) {
    return this.sync.api.updateChannelState(this.id, { name });
  }

  async setDescription(description: string) {
    return this.sync.api.updateChannelState(this.id, { description });
  }

  async setPosition(position: number) {
    return this.sync.api.updateChannelState(this.id, { position });
  }

  async setParent(parent: Channel | number) {
    return this.sync.api.updateChannelState(this.id, { parent: idOf(parent) });
  }

  // Channel links handling
  async setLinks(links: number[]) {
    return this.sync.api.updateChannelState(this.id, { links });
  }

  async addLink(channel: Channel | number) {
    const id = idOf(channel);
    if (!this.links.includes(id)) this.links.push(id);
    return this.setLinks(this.links);
  }

  async removeLink(channel: Channel | number) {
    const index = this.links.indexOf(idOf(channel));
    if (index >= 0) this.links.splice(index, 1);
    return this.setLinks(this.links);
  }

  /** Creates a channel under this one */
  async createSubChannel(name: string) {
    return new Channel(await this.sync.api.createChannel(name, this.id), this.sync);
  }

  async delete() {
    return this.sync.api.removeChannel(this.id);
  }

  /** Sends a message to the channel, and to its sub-channels if tree is true */
  async sendMessage(message: string, tree = false) {
    return this.sync.api.sendChannelMessage(this.id, message, tree);
  }

  async getACL() {
    return this.sync.api.getACL(this.id);
  }

  /** Users listening to this channel (without being in it) */
  async getListeners() {
    const sessions = await this.sync.api.getListenerUsers(this.id);
    return sessions.map((session) => this.sync.sessions.get(session));
  }

  async isUserListening(user: User) {
    return this.sync.api.getIsListening(user.session, this.id);
  }

  async setUserListening(user: User, shouldListen: boolean) {
    if (shouldListen) {
      return this.sync.api.addListener(user.session, this.id);
    }

    return this.sync.api.removeListener(user.session, this.id);
  }
}

function idOf(channel: Channel | number) {
  return typeof channel === "number" ? channel : channel.id;
}

export default Channel;
