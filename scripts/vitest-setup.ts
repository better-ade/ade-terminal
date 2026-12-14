import { configure } from "@testing-library/react";

// waitFor and findBy give up after this long. A passing check still returns at once; only a failure takes longer.
configure({ asyncUtilTimeout: 5000 });
