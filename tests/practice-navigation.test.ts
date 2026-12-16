import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "cheerio";
import { WorkspaceFrame } from "../src/components/workspace-frame";

test("Practice is a main destination in both toolbar states, even before the library loads", () => {
  for (const navigationExpanded of [false, true]) {
    for (const [pathname, current] of [
      ["/", "/"], ["/library", "/library"], ["/papers/example", "/library"], ["/practice", "/practice"],
      ["/subjects/resnet", "/subjects"], ["/documents", "/documents"],
    ]) {
      const html = renderToStaticMarkup(createElement(WorkspaceFrame, {
        navigationExpanded, pathname, children: null, state: null, error: "",
        toggleNavigation: () => {}, setPaletteOpen: () => {}, refresh: async () => {},
      }));
      const nav = load(html)("#workspace-navigation");
      const practice = nav.find('a[href="/practice"]');
      assert.equal(practice.length, 1);
      assert.equal(practice.attr("aria-label"), "Practice");
      assert.equal(practice.attr("title"), navigationExpanded ? undefined : "Practice");
      assert.equal(practice.find("span").text(), "Practice");
      assert.equal(practice.find("svg").length, 1);
      assert.equal(nav.find('[aria-current="page"]').length, 1);
      assert.equal(nav.find(".active").attr("href"), current);
      assert.equal(nav.find('[aria-current="page"]').attr("href"), current);
    }
  }
});
