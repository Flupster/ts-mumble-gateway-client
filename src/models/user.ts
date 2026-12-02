import type { ContextActionScope } from "../api.js";
import type MumbleSync from "../sync.js";
import type { MumbleUser } from "../types.js";
import type Channel from "./channel.js";

interface User extends MumbleUser {}

class User {
  declare sync: MumbleSync;

  constructor(data: MumbleUser, sync: MumbleSync) {
    Object.defineProperty(this, "sync", { value: sync, enumerable: false });
    Object.assign(this, data);
  }

  getChannel() {
    return this.sync.channels.get(this.channel) as Channel;
  }

  // State Updates

  async setName(name: string) {
    return this.sync.api.updateUserState(this.session, { name });
  }

  async setMute(mute: boolean) {
    return this.sync.api.updateUserState(this.session, { mute });
  }

  async setDeaf(deaf: boolean) {
    return this.sync.api.updateUserState(this.session, { deaf });
  }

  async setSuppress(suppress: boolean) {
    return this.sync.api.updateUserState(this.session, { suppress });
  }

  async setPrioritySpeaker(prioritySpeaker: boolean) {
    return this.sync.api.updateUserState(this.session, { prioritySpeaker });
  }

  async setChannel(channel: Channel | number) {
    return this.sync.api.updateUserState(this.session, { channel: idOf(channel) });
  }

  async setComment(comment: string) {
    return this.sync.api.updateUserState(this.session, { comment });
  }

  /** The user's certificate chain, DER-encoded as base64 */
  async getCertificateList() {
    return this.sync.api.getCertificateList(this.session);
  }

  // Other stuff
  async sendMessage(message: string) {
    return this.sync.api.sendUserMessage(this.session, message);
  }

  async kick(reason = "") {
    return this.sync.api.kickUser(this.session, reason);
  }

  async addContextAction(action: string, text: string, scope: ContextActionScope) {
    return this.sync.api.addContextAction(this.session, action, text, scope);
  }

  async addToGroup(group: string, channel: Channel | number = 0) {
    return this.sync.api.addUserToGroup(this.session, idOf(channel), group);
  }

  async removeFromGroup(group: string, channel: Channel | number = 0) {
    return this.sync.api.removeUserFromGroup(this.session, idOf(channel), group);
  }

  async getListeningChannels() {
    const channelIds = await this.sync.api.getListenerChannels(this.session);
    return channelIds.map((id) => this.sync.channels.get(id));
  }

  async isListening(channel: Channel | number) {
    return this.sync.api.getIsListening(this.session, idOf(channel));
  }

  async listen(channel: Channel | number, shouldListen = true) {
    if (shouldListen) {
      return this.sync.api.addListener(this.session, idOf(channel));
    }

    return this.sync.api.removeListener(this.session, idOf(channel));
  }

  async getListenerVolume(channel: Channel | number) {
    return this.sync.api.getListenerVolume(this.session, idOf(channel));
  }

  async setListenerVolume(channel: Channel | number, volume: number) {
    return this.sync.api.setListenerVolume(this.session, idOf(channel), volume);
  }

  async getChannelPermissions(channel: Channel | number) {
    return this.sync.api.getUserPermissions(this.session, idOf(channel));
  }

  async hasPermissions(channel: Channel | number, permissions: number) {
    return this.sync.api.hasPermissions(this.session, idOf(channel), permissions);
  }
}

function idOf(channel: Channel | number) {
  return typeof channel === "number" ? channel : channel.id;
}

export default User;
