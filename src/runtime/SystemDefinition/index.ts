import { Cons } from '../../value/Cons/index.js';
import { EvalError } from '../../errors/EvalError/index.js';
import type { LispValue } from '../../types/index.js';

/**
 * One `(:file NAME :depends-on (NAME...))` component of a system.
 */
type Component = {
  name: string;
  dependsOn: string[];
};

const COMPONENTS = ':components';
const DEPENDS_ON = ':depends-on';
const FILE = ':file';

/**
 * Builds the error signaled for a malformed or unsupported `defsystem` form.
 * @param detail what is wrong with the form
 * @return the error to throw
 */
const invalid = (detail: string): EvalError => new EvalError(`defsystem: ${detail}`);

/**
 * @class
 * @classdesc A system defined by `defsystem`: a named set of Lisp source
 * files and the dependencies among them. The definition is checked when it
 * is parsed, so `load-system` never stops halfway because of a mistake in it.
 * @author Keisuke Ikeda
 * @this {SystemDefinition}
 */
export class SystemDefinition extends Object {
  /**
   * Parses the (unevaluated) arguments of a `defsystem` form.
   * @param form the arguments: the system name followed by its options
   * @param directory the prefix put before each component name (empty, or ending with a separator)
   * @return the checked system definition
   */
  static parse(form: Cons, directory: string): SystemDefinition {
    const name = SystemDefinition.parseName(form.car);
    const options = SystemDefinition.parseOptions(form.cdr, [COMPONENTS]);
    const components = SystemDefinition.parseList(options.get(COMPONENTS) ?? Cons.nil).map((each) =>
      SystemDefinition.parseComponent(each),
    );
    const files = SystemDefinition.sort(components).map((each) => `${directory}${each}.lisp`);

    return new SystemDefinition(name, files);
  }

  /**
   * Returns the directory part of a path, including the trailing separator,
   * so that it can be put before a file name. Written without `node:path` to
   * keep the library bundle usable in browsers.
   * @param path the file path
   * @return the directory prefix, or an empty string when the path has none
   */
  static directoryOf(path: string): string {
    return path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
  }

  /**
   * Converts a system or component designator (a string or a symbol) to its name.
   * @param value the designator
   * @return the name
   */
  static parseName(value: LispValue): string {
    if (Cons.isString(value) && value !== '') {
      return value;
    }
    if (Cons.isSymbol(value) && !value.name.startsWith(':')) {
      return value.name;
    }
    throw invalid(`"${String(value)}" is not a name`);
  }

  /**
   * Converts a proper list to an array.
   * @param value the list
   * @return the elements
   */
  static parseList(value: LispValue): LispValue[] {
    const elements: LispValue[] = [];
    let current = value;
    while (Cons.isCons(current)) {
      elements.push(current.car);
      current = current.cdr;
    }
    if (Cons.isNotNil(current)) {
      throw invalid(`"${String(value)}" is not a list`);
    }

    return elements;
  }

  /**
   * Parses a list of alternating option keywords and values. Anything not
   * supported is an error, so that a typo or an ASDF option kei-lisp does
   * not implement is never silently ignored.
   * @param value the option list
   * @param supported the names of the supported options
   * @return the option values by option name
   */
  static parseOptions(value: LispValue, supported: readonly string[]): Map<string, LispValue> {
    const elements = SystemDefinition.parseList(value);
    const options = new Map<string, LispValue>();
    for (let index = 0; index < elements.length; index += 2) {
      const option = String(elements[index]);
      if (!supported.includes(option)) {
        throw invalid(`option "${option}" is not supported`);
      }
      if (options.has(option)) {
        throw invalid(`option "${option}" is given more than once`);
      }
      if (index + 1 >= elements.length) {
        throw invalid(`option "${option}" has no value`);
      }
      options.set(option, elements[index + 1]);
    }

    return options;
  }

  /**
   * Parses one component of the `:components` option.
   * @param value the component form
   * @return the component
   */
  static parseComponent(value: LispValue): Component {
    if (!Cons.isCons(value) || String(value.car) !== FILE || !Cons.isCons(value.cdr)) {
      throw invalid(`component "${String(value)}" is not supported`);
    }
    const options = SystemDefinition.parseOptions(value.cdr.cdr, [DEPENDS_ON]);

    return {
      name: SystemDefinition.parseName(value.cdr.car),
      dependsOn: SystemDefinition.parseList(options.get(DEPENDS_ON) ?? Cons.nil).map((each) =>
        SystemDefinition.parseName(each),
      ),
    };
  }

  /**
   * Orders components so that each comes after the ones it depends on,
   * keeping the written order otherwise.
   * @param components the components in written order
   * @return the component names in load order
   */
  static sort(components: readonly Component[]): string[] {
    const byName = new Map<string, Component>();
    for (const each of components) {
      if (byName.has(each.name)) {
        throw invalid(`file "${each.name}" is listed more than once`);
      }
      byName.set(each.name, each);
    }
    for (const { name, dependsOn } of components) {
      const unknown = dependsOn.find((each) => !byName.has(each));
      if (unknown !== undefined) {
        throw invalid(`file "${name}" depends on unknown file "${unknown}"`);
      }
    }

    const sorted = new Set<string>();
    const visit = (component: Component, ancestors: readonly string[]): void => {
      if (sorted.has(component.name)) {
        return;
      }
      const route = [...ancestors, component.name];
      if (ancestors.includes(component.name)) {
        const cycle = route.slice(route.indexOf(component.name)).join(' -> ');
        throw invalid(`circular dependency: ${cycle}`);
      }
      for (const each of components) {
        if (component.dependsOn.includes(each.name)) {
          visit(each, route);
        }
      }
      sorted.add(component.name);
    };
    for (const each of components) {
      visit(each, []);
    }

    return [...sorted];
  }

  /**
   * The system name.
   */
  readonly name: string;
  /**
   * The paths of the component files, each after the files it depends on.
   */
  readonly files: readonly string[];

  /**
   * Constructor.
   * @constructor
   * @param name the system name
   * @param files the paths of the component files in load order
   */
  constructor(name: string, files: readonly string[]) {
    super();
    this.name = name;
    this.files = files;
  }
}
