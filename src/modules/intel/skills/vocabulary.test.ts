import { describe, expect, it } from "vitest";

import { buildVocabulary, skillsIn } from "./vocabulary";

const vocab = buildVocabulary(["Terraform Cloud", "Pencil sketching"]);
const names = (text: string) => skillsIn(text, vocab).map((skill) => skill.name);

describe("finding skills in a job's text", () => {
  it("finds a skill by any of its spellings, once, under its name", () => {
    expect(names("We use React.js, reactjs and ReactJS daily, plus TypeScript and Node.js.")).toEqual(["React", "TypeScript", "Node.js"]);
  });

  it("reads C++, C# and .NET as themselves, not as C or a word", () => {
    expect(names("C++ and C# developers; .NET experience; we don't use C.")).toEqual(["C++", "C#", ".NET"]);
  });

  it("matches whole words only", () => {
    expect(names("Javascript lovers, but we dislike Javanese cooking and gopher snacks.")).toEqual(["JavaScript"]);
    expect(names("Experience with Reactive programming and Restaurant systems")).toEqual([]);
  });

  it("prefers the longer name, and ignores very short ones", () => {
    expect(names("React Native apps")).toEqual(["React Native"]);
    expect(names("go to the R and C meeting")).toEqual([]);
    expect(names("Experience in Golang services")).toEqual(["Golang"]);
  });

  it("learns the skills seen elsewhere", () => {
    expect(names("Terraform Cloud experience")).toContain("Terraform Cloud");
    expect(names("Some pencil sketching")).toEqual(["Pencil sketching"]);
  });

  it("finds nothing in an empty text or with an empty vocabulary", () => {
    expect(names("")).toEqual([]);
    expect(skillsIn("React", { names: new Map(), matcher: null })).toEqual([]);
  });
});
