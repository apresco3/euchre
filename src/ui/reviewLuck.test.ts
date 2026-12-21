import { describe, expect, it } from "vitest";
import { type LuckVoice, luckSentence, tenth } from "./reviewLuck";

const you: LuckVoice = { name: null, opponents: "West & East", seats: ["You", "West", "Partner", "East"] };
const sam: LuckVoice = { name: "Sam", opponents: "West & East", seats: ["Sam", "West", "Partner", "East"] };

describe("luckSentence", () => {
  it("says who the cards favoured and what the play did, to the nearest half point", () => {
    expect(luckSentence({ result: -3, cards: -2.1, play: -0.9 }, you)).toBe("You lost by 3. The cards favoured West & East by about 2 points; the play cost your side about 1.");
    expect(luckSentence({ result: 4, cards: 3.2, play: 0.8 }, you)).toBe("You won by 4. The cards favoured your side by about 3 points; the play gained it about 1.");
    expect(luckSentence({ result: 2, cards: -1.1, play: 3.1 }, you)).toBe("You won by 2. The cards favoured West & East by about 1 point; the play gained your side about 3.");
    expect(luckSentence({ result: 1, cards: 1.6, play: -0.6 }, you)).toBe("You won by 1. The cards favoured your side by about 1.5 points; the play cost it about half a point.");
  });

  it("calls a part under a quarter of a point even", () => {
    expect(luckSentence({ result: -3, cards: -0.2, play: -2.8 }, you)).toBe("You lost by 3. The cards were about even; the play cost your side about 3.");
    expect(luckSentence({ result: 5, cards: 5.1, play: -0.1 }, you)).toBe("You won by 5. The cards favoured your side by about 5 points; the play made little difference.");
  });

  it("names the player of a shared game", () => {
    expect(luckSentence({ result: -3, cards: -2.1, play: -0.9 }, sam)).toBe("Sam lost by 3. The cards favoured West & East by about 2 points; the play cost Sam's side about 1.");
    expect(luckSentence({ result: 6, cards: 4, play: 2 }, sam)).toBe("Sam won by 6. The cards favoured Sam's side by about 4 points; the play gained it about 2.");
  });
});

describe("tenth", () => {
  it("signs a figure and drops what rounds to nothing", () => {
    expect(tenth(0.64)).toBe("+0.6");
    expect(tenth(-2.06)).toBe("−2.1");
    expect(tenth(0.04)).toBe("0");
    expect(tenth(-0.04)).toBe("0");
    expect(tenth(3)).toBe("+3.0");
  });
});
