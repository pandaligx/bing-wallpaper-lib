import { computed, Scroll, View, windowSize } from "nsh";
import { smoothWheel, uiFontSize } from "../preferences";
import { Text } from "./Text";

import { noteRows } from "../releaseNotes";
export { noteRows } from "../releaseNotes";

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
