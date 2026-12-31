import { effect, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import { page, videoPage } from "../library";
import { videoCount } from "../motion";
import { t, uiFontSize } from "../preferences";
import { bothGalleries, clearSearch, matchCount, searchBusy, searchDraft, searching } from "../search";
import { Action } from "./Action";
import { glass } from "./Glass";
import { Text } from "./Text";

export function SearchBox(props: { composing: (state: boolean) => void; input: (node: InputRef) => void; close: () => void }) {
  let field: InputRef | undefined;
  effect(() => () => props.composing(false));
  const hint = () => t(videoPage() ? "Search videos" : page() === "local" ? "File name" :
    page() === "home" && bothGalleries() ? "Bing and Spotlight" : "Title, place or date");
  return (
    <View testID="search-box" class="h-7 min-w-0 flex-1 flex-row items-center rounded-full pl-2" style={glass("well")}>
      <Input testID="search-input" autoFocus maxLength={96} autoCorrect={false} autoCapitalize="none"
        ref={node => { field = node; props.input(node); }}
        accessibilityLabel={t("Search wallpapers")} placeholder={hint()}
        class="h-full min-w-0 flex-1 rounded-full bg-transparent px-1 text-xs text-foreground focus-visible:ring-1 focus-visible:ring-muted-foreground/60"
        onCompositionChange={({composing}) => props.composing(composing)}
        value={searchDraft()} onChange={({value}) => searchDraft.set(value)}
        style={{ fontSize: uiFontSize() }} />
      <If when={searching()}>
        <Text testID="search-count" accessibilityLiveRegion="polite" class="px-1 text-xs text-muted-foreground">
          {videoPage() ? String(videoCount() ?? "…") : searchBusy() ? "…" : String(matchCount())}
        </Text>
      </If>
      <If when={page() === "home"}>
        <Action inline small id="search-both" icon="layers" selected={bothGalleries()} label={t("Search both galleries")}
          press={() => { bothGalleries.set(!bothGalleries()); field?.focus(); }} />
      </If>
      <Action inline small id="search-clear" icon="x" label={t(searchDraft() ? "Clear search" : "Close search")}
        press={() => {
          if (searchDraft()) { clearSearch(); field?.focus(); }
          else props.close();
        }} />
    </View>
  );
}

export function EmptySearch() {
  return <If when={!searchBusy() && searching() && matchCount() === 0}>
    <View testID="search-empty" class="self-center items-center pt-6">
      <Text class="text-xs text-muted-foreground">{t("No matching wallpapers")}</Text>
    </View>
  </If>;
}
