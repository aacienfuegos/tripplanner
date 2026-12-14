// La entrada /vitest extiende el expect de vitest y aumenta su Assertion<R, T>.
// La principal aumenta jest.Matchers, que vitest 5 ya no declara.
import "@testing-library/jest-dom/vitest";
