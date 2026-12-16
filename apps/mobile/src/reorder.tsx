// Press and hold a part's handle, then drag it to its new place.
import { useRef, useState, type ReactNode } from 'react';
import { Animated, PanResponder, Text, View } from 'react-native';
import { useColors } from './ui';

const HOLD_MS = 300;

export function Reorder({ keys, onMove, onDragging, render }: {
  keys: number[];
  onMove: (from: number, to: number) => void;
  /** Lets the screen stop scrolling while a part is held. */
  onDragging: (held: boolean) => void;
  render: (index: number, handle: ReactNode) => ReactNode;
}) {
  const boxes = useRef(new Map<number, { y: number; height: number }>());
  return (
    <>
      {keys.map((key, index) => (
        <Item key={key} onDragging={onDragging} onLayout={box => boxes.current.set(key, box)}
          onDrop={dy => {
            const me = boxes.current.get(key);
            if (!me) return;
            const middle = me.y + me.height / 2 + dy;
            // The new place is the number of other parts whose middle is above this one's.
            const to = keys.filter(k => k !== key && boxes.current.has(k) && boxes.current.get(k)!.y + boxes.current.get(k)!.height / 2 < middle).length;
            if (to !== index) onMove(index, to);
          }}>
          {handle => render(index, handle)}
        </Item>
      ))}
    </>
  );
}

function Item({ children, onDrop, onLayout, onDragging }: {
  children: (handle: ReactNode) => ReactNode;
  onDrop: (dy: number) => void;
  onLayout: (box: { y: number; height: number }) => void;
  onDragging: (held: boolean) => void;
}) {
  const c = useColors();
  const y = useRef(new Animated.Value(0)).current;
  const [held, setHeld] = useState(false);
  const active = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ onDrop, onDragging });
  latest.current = { onDrop, onDragging };
  const release = (dy?: number) => {
    clearTimeout(timer.current);
    if (active.current) {
      active.current = false;
      setHeld(false);
      latest.current.onDragging(false);
      if (dy !== undefined) latest.current.onDrop(dy);
    }
    y.setValue(0);
  };
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => {
      timer.current = setTimeout(() => { active.current = true; setHeld(true); latest.current.onDragging(true); }, HOLD_MS);
    },
    onPanResponderMove: (_e, g) => { if (active.current) y.setValue(g.dy); else if (Math.abs(g.dy) > 8) clearTimeout(timer.current); },
    onPanResponderRelease: (_e, g) => release(g.dy),
    onPanResponderTerminationRequest: () => !active.current,
    onPanResponderTerminate: () => release(),
  })).current;
  const handle = (
    <View {...pan.panHandlers} accessibilityLabel="Press and hold, then drag to reorder" style={{ padding: 8 }}>
      <Text style={{ color: c.muted, fontSize: 22 }}>⠿</Text>
    </View>
  );
  return (
    <Animated.View onLayout={e => onLayout(e.nativeEvent.layout)} style={{ transform: [{ translateY: y }], zIndex: held ? 2 : 0, opacity: held ? 0.85 : 1 }}>
      {children(handle)}
    </Animated.View>
  );
}
