import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Fade, Press, Sheet, readMotionTokens } from "@/components/motion";

describe("readMotionTokens (§4 token wiring)", () => {
  const spec = readMotionTokens((name) => {
    const vars: Record<string, string> = {
      "--dur-fast": "150ms",
      "--dur-base": "250ms",
      "--dur-slow": "300ms",
      "--ease-fast": "ease-out",
      "--ease-base": "cubic-bezier(0.2, 0, 0, 1)",
      "--ease-slow": "ease-out",
      "--ease-exit": "ease-in",
    };
    return vars[name] ?? "";
  });

  it("parses durations from ms vars to framer seconds", () => {
    expect(spec.duration("--dur-fast")).toBe(0.15);
    expect(spec.duration("--dur-base")).toBe(0.25);
    expect(spec.duration("--dur-slow")).toBe(0.3);
  });

  it("parses easings from vars to framer easing values", () => {
    expect(spec.ease("--ease-base")).toEqual([0.2, 0, 0, 1]);
    expect(spec.ease("--ease-fast")).toBe("easeOut");
    expect(spec.ease("--ease-exit")).toBe("easeIn");
    expect(readMotionTokens(() => "").ease("--ease-fast")).toBe("linear"); // unknown/empty -> linear
  });

  it("reduced-motion override (1ms vars) collapses to effectively-instant duration", () => {
    const reduced = readMotionTokens(() => "1ms");
    expect(reduced.duration("--dur-base")).toBe(0.001);
  });
});

describe("Fade (§4 page/view transition)", () => {
  it("renders children with opacity 0 initial state", () => {
    const html = renderToStaticMarkup(
      <Fade>
        <p>hello</p>
      </Fade>,
    );
    expect(html).toContain("opacity:0");
    expect(html).toContain("hello");
  });
});

describe("Press (§5 button active state)", () => {
  it("renders a button element with passthrough props", () => {
    const html = renderToStaticMarkup(
      <Press type="button" disabled>
        Save
      </Press>,
    );
    expect(html).toContain("<button");
    expect(html).toContain("disabled");
    expect(html).toContain("Save");
  });

  it("strips framer-motion animation props (type-level guard; typecheck fails if the Omit regresses)", () => {
    // @ts-expect-error Press must not expose framer-motion props (CLAUDE.md rule 5)
    renderToStaticMarkup(<Press initial={{ opacity: 0 }}>x</Press>);
    // @ts-expect-error Press must not expose framer-motion props (CLAUDE.md rule 5)
    renderToStaticMarkup(<Press whileHover={{ scale: 1.05 }}>x</Press>);
  });
});

describe("Sheet (§5 bottom sheet)", () => {
  it("closed renders nothing", () => {
    expect(renderToStaticMarkup(<Sheet open={false}>x</Sheet>)).toBe("");
  });

  it("open renders a dialog starting off-screen (translateY 100%)", () => {
    const html = renderToStaticMarkup(<Sheet open>content</Sheet>);
    expect(html).toContain('role="dialog"');
    expect(html).toContain("aria-modal");
    expect(html).toContain("translateY(100%)");
    expect(html).toContain("content");
  });

  it("P3.17: label passthrough names the dialog wrapper (§5)", () => {
    const html = renderToStaticMarkup(
      <Sheet open label="Call log">content</Sheet>,
    );
    expect(html).toContain('aria-label="Call log"');
  });
});
