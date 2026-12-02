// murmur-sync-client's own src/test.ts with only the imports changed: it must still compile.
// (It imported Events from its internal ./events, which the package exports as ManagerEvents.)
import MumbleSync, { ManagerEvents as Events } from "../src/index";

const mumble = new MumbleSync("ws://127.0.0.1:8000");

mumble.socket.onAny((...args) => {
    console.log("on any", { args })
})

mumble.socket.on("error", e => {
    console.error(e);
});

mumble.socket.on("connect", () => {
    console.log("connected");
})

mumble.on(Events.UserConnected, (user) => {
    console.log("user", user);
})