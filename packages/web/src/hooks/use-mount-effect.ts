import {useEffect} from "react";

export function useMountEffect(effect: () => void | (() => void)) {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once on mount by definition
  useEffect(effect, []);
}
