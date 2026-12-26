import { describe, expect, it } from "vitest";
import { emptySplit, parallelKey, removeChat, showChat } from "./parallel-chats";

describe("parallel conversations", () => {
  it("isolates main, task and direct conversations even when ids coincide", () => {
    const keys = [{botId:"a"},{botId:"a",threadId:"a"},{botId:"b",threadId:"a"},{directId:"a"}].map(parallelKey);
    expect(new Set(keys).size).toBe(4);
  });
  it("keeps two visible panes and restores hidden tabs when another closes", () => {
    const both = showChat(showChat(emptySplit,"a"),"b");
    expect(both.visible).toEqual(["a","b"]);
    const next = showChat(showChat(both,"a"),"c");
    expect(next.tabs).toEqual(["a","b","c"]);
    expect(next.visible).toEqual(["c","b"]);
    expect(removeChat(next,"b").visible).toEqual(["c","a"]);
    expect(removeChat(next,"a").visible).toEqual(["c","b"]);
    expect(removeChat(removeChat(both,"a"),"b")).toEqual(emptySplit);
  });
  it("restores both panes after expanding and selecting the same task",()=>{
    const both=showChat(showChat(emptySplit,"a"),"b");
    expect(showChat({...both,expanded:true},"b")).toEqual(both);
  });
});
