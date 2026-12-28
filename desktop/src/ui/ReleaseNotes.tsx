import { computed, Scroll, View, windowSize } from "nsh";
import { smoothWheel, uiFontSize } from "../preferences";
import { Text } from "./Text";

interface Note { heading:boolean; text:string }

// The signed release format also includes older, single-paragraph releases.
// Keep version numbers, file extensions and URLs intact. Never interpret HTML.
export function noteRows(text:string): Note[] {
  const rows:Note[]=[];
  for (const line of text.replace(/\r\n?/g, "\n").split("\n")) {
    const trimmed=line.trim();
    if (!trimmed) continue;
    const heading=/^#{1,6}\s+/.test(trimmed) || /^\*\*[^*]+\*\*$/.test(trimmed);
    const bullet=/^(?:[-*•·–]|\d+[.)、])\s+/;
    const content=trimmed.replace(/^#{1,6}\s+/,"").replace(bullet,"").replace(/\*\*([^*]+)\*\*/g,"$1").replace(/`([^`]+)`/g,"$1");
    const parts=heading || bullet.test(trimmed) ? [content] : content
      .replace(/([。！？；])(?=[^\s”’」』])/g,"$1\n")
      .replace(/([。！？；.!?;])\s+(?=[^\s])/g,"$1\n")
      .split("\n");
    for (const value of parts) {
      const item=value.trim();
      if (item) rows.push({heading,text:item});
    }
  }
  return rows;
}

export function ReleaseNotes(props:{text:string; reserve:number}) {
  const rows=computed(()=>noteRows(props.text));
  return <Scroll testID="release-notes" smoothWheel={smoothWheel()} class="min-h-0"
    style={{maxHeight:Math.max(42,Math.min(windowSize().height*0.55,
      windowSize().height-props.reserve*uiFontSize()/12))}}>
    <View class="gap-2 py-1 pr-2">
      <Each of={rows()}>
        {(item,index) => <View class="flex-row items-start gap-2" testID={"note-row-"+index()}>
          <If when={!item().heading}>
            <View importantForAccessibility="no" class="h-1.5 w-1.5 shrink-0 rounded-full bg-primary"
              style={{marginTop:Math.round(uiFontSize()*.48)}} />
          </If>
          <Text class={"min-w-0 flex-1 text-foreground "+(item().heading ? "pt-1 text-sm font-semibold" : "text-xs")}>
            {item().text}
          </Text>
        </View>}
      </Each>
    </View>
  </Scroll>;
}
