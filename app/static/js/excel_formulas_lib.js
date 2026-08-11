/**
 * Excel Formulas catalog + Insert Function dialog for DocManager spreadsheet editor.
 */
(function (global) {
  "use strict";

  const CATEGORIES = [
    "Most Recently Used",
    "All",
    "Financial",
    "Logical",
    "Text",
    "Date & Time",
    "Lookup & Reference",
    "Math & Trig",
    "Statistical",
    "Information",
    "Engineering",
  ];

  /** @type {Array<{name:string,category:string,syntax:string,description:string}>} */
  const FUNCTIONS = [
    // Math & Trig / Statistical aggregates
    { name: "SUM", category: "Math & Trig", syntax: "SUM(number1,[number2],...)", description: "Adds all numbers in a range of cells." },
    { name: "SUMIF", category: "Math & Trig", syntax: "SUMIF(range,criteria,[sum_range])", description: "Adds cells that meet a condition." },
    { name: "SUMPRODUCT", category: "Math & Trig", syntax: "SUMPRODUCT(array1,[array2],...)", description: "Returns the sum of products of corresponding ranges." },
    { name: "SUMSQ", category: "Math & Trig", syntax: "SUMSQ(number1,[number2],...)", description: "Returns the sum of the squares of the arguments." },
    { name: "PRODUCT", category: "Math & Trig", syntax: "PRODUCT(number1,[number2],...)", description: "Multiplies its arguments." },
    { name: "ABS", category: "Math & Trig", syntax: "ABS(number)", description: "Returns the absolute value of a number." },
    { name: "SIGN", category: "Math & Trig", syntax: "SIGN(number)", description: "Returns the sign of a number." },
    { name: "INT", category: "Math & Trig", syntax: "INT(number)", description: "Rounds a number down to the nearest integer." },
    { name: "TRUNC", category: "Math & Trig", syntax: "TRUNC(number,[num_digits])", description: "Truncates a number to an integer." },
    { name: "ROUND", category: "Math & Trig", syntax: "ROUND(number,num_digits)", description: "Rounds a number to a specified number of digits." },
    { name: "ROUNDUP", category: "Math & Trig", syntax: "ROUNDUP(number,num_digits)", description: "Rounds a number up, away from zero." },
    { name: "ROUNDDOWN", category: "Math & Trig", syntax: "ROUNDDOWN(number,num_digits)", description: "Rounds a number down, toward zero." },
    { name: "CEILING", category: "Math & Trig", syntax: "CEILING(number,significance)", description: "Rounds a number up to the nearest multiple of significance." },
    { name: "FLOOR", category: "Math & Trig", syntax: "FLOOR(number,significance)", description: "Rounds a number down to the nearest multiple of significance." },
    { name: "MOD", category: "Math & Trig", syntax: "MOD(number,divisor)", description: "Returns the remainder after division." },
    { name: "POWER", category: "Math & Trig", syntax: "POWER(number,power)", description: "Returns the result of a number raised to a power." },
    { name: "SQRT", category: "Math & Trig", syntax: "SQRT(number)", description: "Returns a positive square root." },
    { name: "EXP", category: "Math & Trig", syntax: "EXP(number)", description: "Returns e raised to the power of a given number." },
    { name: "LN", category: "Math & Trig", syntax: "LN(number)", description: "Returns the natural logarithm of a number." },
    { name: "LOG", category: "Math & Trig", syntax: "LOG(number,[base])", description: "Returns the logarithm of a number to a specified base." },
    { name: "LOG10", category: "Math & Trig", syntax: "LOG10(number)", description: "Returns the base-10 logarithm of a number." },
    { name: "PI", category: "Math & Trig", syntax: "PI()", description: "Returns the value of pi." },
    { name: "RAND", category: "Math & Trig", syntax: "RAND()", description: "Returns a random number between 0 and 1." },
    { name: "RANDBETWEEN", category: "Math & Trig", syntax: "RANDBETWEEN(bottom,top)", description: "Returns a random integer between the numbers you specify." },
    { name: "EVEN", category: "Math & Trig", syntax: "EVEN(number)", description: "Rounds a number up to the nearest even integer." },
    { name: "ODD", category: "Math & Trig", syntax: "ODD(number)", description: "Rounds a number up to the nearest odd integer." },
    { name: "FACT", category: "Math & Trig", syntax: "FACT(number)", description: "Returns the factorial of a number." },
    { name: "SIN", category: "Math & Trig", syntax: "SIN(number)", description: "Returns the sine of an angle (radians)." },
    { name: "COS", category: "Math & Trig", syntax: "COS(number)", description: "Returns the cosine of an angle (radians)." },
    { name: "TAN", category: "Math & Trig", syntax: "TAN(number)", description: "Returns the tangent of an angle (radians)." },
    { name: "ASIN", category: "Math & Trig", syntax: "ASIN(number)", description: "Returns the arcsine of a number." },
    { name: "ACOS", category: "Math & Trig", syntax: "ACOS(number)", description: "Returns the arccosine of a number." },
    { name: "ATAN", category: "Math & Trig", syntax: "ATAN(number)", description: "Returns the arctangent of a number." },
    { name: "ATAN2", category: "Math & Trig", syntax: "ATAN2(x_num,y_num)", description: "Returns the arctangent from x- and y-coordinates." },
    { name: "DEGREES", category: "Math & Trig", syntax: "DEGREES(angle)", description: "Converts radians to degrees." },
    { name: "RADIANS", category: "Math & Trig", syntax: "RADIANS(angle)", description: "Converts degrees to radians." },

    // Statistical
    { name: "AVERAGE", category: "Statistical", syntax: "AVERAGE(number1,[number2],...)", description: "Returns the average (arithmetic mean) of its arguments." },
    { name: "AVERAGEIF", category: "Statistical", syntax: "AVERAGEIF(range,criteria,[average_range])", description: "Returns the average of cells that meet a condition." },
    { name: "COUNT", category: "Statistical", syntax: "COUNT(value1,[value2],...)", description: "Counts how many numbers are in the list of arguments." },
    { name: "COUNTA", category: "Statistical", syntax: "COUNTA(value1,[value2],...)", description: "Counts how many values are in the list of arguments." },
    { name: "COUNTBLANK", category: "Statistical", syntax: "COUNTBLANK(range)", description: "Counts the number of blank cells in a range." },
    { name: "COUNTIF", category: "Statistical", syntax: "COUNTIF(range,criteria)", description: "Counts the number of cells that meet a condition." },
    { name: "MIN", category: "Statistical", syntax: "MIN(number1,[number2],...)", description: "Returns the minimum value in a list of arguments." },
    { name: "MAX", category: "Statistical", syntax: "MAX(number1,[number2],...)", description: "Returns the maximum value in a list of arguments." },
    { name: "MEDIAN", category: "Statistical", syntax: "MEDIAN(number1,[number2],...)", description: "Returns the median of the given numbers." },
    { name: "MODE", category: "Statistical", syntax: "MODE(number1,[number2],...)", description: "Returns the most common value in a data set." },
    { name: "LARGE", category: "Statistical", syntax: "LARGE(array,k)", description: "Returns the k-th largest value in a data set." },
    { name: "SMALL", category: "Statistical", syntax: "SMALL(array,k)", description: "Returns the k-th smallest value in a data set." },
    { name: "STDEV", category: "Statistical", syntax: "STDEV(number1,[number2],...)", description: "Estimates standard deviation based on a sample." },
    { name: "STDEVP", category: "Statistical", syntax: "STDEVP(number1,[number2],...)", description: "Calculates standard deviation based on the entire population." },
    { name: "VAR", category: "Statistical", syntax: "VAR(number1,[number2],...)", description: "Estimates variance based on a sample." },
    { name: "VARP", category: "Statistical", syntax: "VARP(number1,[number2],...)", description: "Calculates variance based on the entire population." },
    { name: "RANK", category: "Statistical", syntax: "RANK(number,ref,[order])", description: "Returns the rank of a number in a list of numbers." },

    // Logical
    { name: "IF", category: "Logical", syntax: "IF(logical_test,value_if_true,[value_if_false])", description: "Specifies a logical test to perform." },
    { name: "IFS", category: "Logical", syntax: "IFS(logical_test1,value1,[logical_test2,value2],...)", description: "Checks whether one or more conditions are met and returns a value." },
    { name: "IFERROR", category: "Logical", syntax: "IFERROR(value,value_if_error)", description: "Returns a value you specify if a formula evaluates to an error." },
    { name: "IFNA", category: "Logical", syntax: "IFNA(value,value_if_na)", description: "Returns the value you specify if the expression resolves to #N/A." },
    { name: "AND", category: "Logical", syntax: "AND(logical1,[logical2],...)", description: "Returns TRUE if all arguments are TRUE." },
    { name: "OR", category: "Logical", syntax: "OR(logical1,[logical2],...)", description: "Returns TRUE if any argument is TRUE." },
    { name: "XOR", category: "Logical", syntax: "XOR(logical1,[logical2],...)", description: "Returns a logical exclusive OR of all arguments." },
    { name: "NOT", category: "Logical", syntax: "NOT(logical)", description: "Reverses the logic of its argument." },
    { name: "TRUE", category: "Logical", syntax: "TRUE()", description: "Returns the logical value TRUE." },
    { name: "FALSE", category: "Logical", syntax: "FALSE()", description: "Returns the logical value FALSE." },

    // Text
    { name: "CONCAT", category: "Text", syntax: "CONCAT(text1,[text2],...)", description: "Combines text from multiple ranges and/or strings." },
    { name: "CONCATENATE", category: "Text", syntax: "CONCATENATE(text1,[text2],...)", description: "Joins several text items into one text item." },
    { name: "TEXTJOIN", category: "Text", syntax: "TEXTJOIN(delimiter,ignore_empty,text1,[text2],...)", description: "Combines text with a delimiter." },
    { name: "LEFT", category: "Text", syntax: "LEFT(text,[num_chars])", description: "Returns the leftmost characters from a text value." },
    { name: "RIGHT", category: "Text", syntax: "RIGHT(text,[num_chars])", description: "Returns the rightmost characters from a text value." },
    { name: "MID", category: "Text", syntax: "MID(text,start_num,num_chars)", description: "Returns a specific number of characters from a text string." },
    { name: "LEN", category: "Text", syntax: "LEN(text)", description: "Returns the number of characters in a text string." },
    { name: "UPPER", category: "Text", syntax: "UPPER(text)", description: "Converts text to uppercase." },
    { name: "LOWER", category: "Text", syntax: "LOWER(text)", description: "Converts text to lowercase." },
    { name: "PROPER", category: "Text", syntax: "PROPER(text)", description: "Capitalizes the first letter in each word of a text value." },
    { name: "TRIM", category: "Text", syntax: "TRIM(text)", description: "Removes spaces from text." },
    { name: "CLEAN", category: "Text", syntax: "CLEAN(text)", description: "Removes all nonprintable characters from text." },
    { name: "SUBSTITUTE", category: "Text", syntax: "SUBSTITUTE(text,old_text,new_text,[instance_num])", description: "Substitutes new text for old text in a text string." },
    { name: "REPLACE", category: "Text", syntax: "REPLACE(old_text,start_num,num_chars,new_text)", description: "Replaces characters within text." },
    { name: "REPT", category: "Text", syntax: "REPT(text,number_times)", description: "Repeats text a given number of times." },
    { name: "FIND", category: "Text", syntax: "FIND(find_text,within_text,[start_num])", description: "Finds one text value within another (case-sensitive)." },
    { name: "SEARCH", category: "Text", syntax: "SEARCH(find_text,within_text,[start_num])", description: "Finds one text value within another (not case-sensitive)." },
    { name: "EXACT", category: "Text", syntax: "EXACT(text1,text2)", description: "Checks to see if two text values are identical." },
    { name: "VALUE", category: "Text", syntax: "VALUE(text)", description: "Converts a text argument to a number." },
    { name: "TEXT", category: "Text", syntax: "TEXT(value,format_text)", description: "Formats a number and converts it to text." },
    { name: "CHAR", category: "Text", syntax: "CHAR(number)", description: "Returns the character specified by the code number." },
    { name: "CODE", category: "Text", syntax: "CODE(text)", description: "Returns a numeric code for the first character in a text string." },
    { name: "T", category: "Text", syntax: "T(value)", description: "Converts its arguments to text." },
    { name: "N", category: "Information", syntax: "N(value)", description: "Returns a value converted to a number." },

    // Date & Time
    { name: "TODAY", category: "Date & Time", syntax: "TODAY()", description: "Returns the serial number of today's date." },
    { name: "NOW", category: "Date & Time", syntax: "NOW()", description: "Returns the serial number of the current date and time." },
    { name: "DATE", category: "Date & Time", syntax: "DATE(year,month,day)", description: "Returns the serial number of a particular date." },
    { name: "YEAR", category: "Date & Time", syntax: "YEAR(serial_number)", description: "Converts a serial number to a year." },
    { name: "MONTH", category: "Date & Time", syntax: "MONTH(serial_number)", description: "Converts a serial number to a month." },
    { name: "DAY", category: "Date & Time", syntax: "DAY(serial_number)", description: "Converts a serial number to a day of the month." },
    { name: "HOUR", category: "Date & Time", syntax: "HOUR(serial_number)", description: "Converts a serial number to an hour." },
    { name: "MINUTE", category: "Date & Time", syntax: "MINUTE(serial_number)", description: "Converts a serial number to a minute." },
    { name: "SECOND", category: "Date & Time", syntax: "SECOND(serial_number)", description: "Converts a serial number to a second." },
    { name: "WEEKDAY", category: "Date & Time", syntax: "WEEKDAY(serial_number,[return_type])", description: "Converts a serial number to a day of the week." },
    { name: "EDATE", category: "Date & Time", syntax: "EDATE(start_date,months)", description: "Returns the serial number of the date that is the indicated number of months before or after the start date." },
    { name: "EOMONTH", category: "Date & Time", syntax: "EOMONTH(start_date,months)", description: "Returns the serial number of the last day of the month before or after a specified number of months." },
    { name: "DAYS", category: "Date & Time", syntax: "DAYS(end_date,start_date)", description: "Returns the number of days between two dates." },
    { name: "TIME", category: "Date & Time", syntax: "TIME(hour,minute,second)", description: "Returns the serial number of a particular time." },
    { name: "YEARFRAC", category: "Date & Time", syntax: "YEARFRAC(start_date,end_date,[basis])", description: "Returns the year fraction representing the number of whole days between start_date and end_date." },

    // Lookup & Reference
    { name: "VLOOKUP", category: "Lookup & Reference", syntax: "VLOOKUP(lookup_value,table_array,col_index_num,[range_lookup])", description: "Looks in the first column of an array and moves across the row to return the value of a cell." },
    { name: "HLOOKUP", category: "Lookup & Reference", syntax: "HLOOKUP(lookup_value,table_array,row_index_num,[range_lookup])", description: "Looks in the top row of an array and returns the value of the indicated cell." },
    { name: "INDEX", category: "Lookup & Reference", syntax: "INDEX(array,row_num,[column_num])", description: "Uses an index to choose a value from a reference or array." },
    { name: "MATCH", category: "Lookup & Reference", syntax: "MATCH(lookup_value,lookup_array,[match_type])", description: "Looks up values in a reference or array." },
    { name: "CHOOSE", category: "Lookup & Reference", syntax: "CHOOSE(index_num,value1,[value2],...)", description: "Chooses a value from a list of values." },
    { name: "ROW", category: "Lookup & Reference", syntax: "ROW([reference])", description: "Returns the row number of a reference." },
    { name: "COLUMN", category: "Lookup & Reference", syntax: "COLUMN([reference])", description: "Returns the column number of a reference." },
    { name: "ROWS", category: "Lookup & Reference", syntax: "ROWS(array)", description: "Returns the number of rows in a reference." },
    { name: "COLUMNS", category: "Lookup & Reference", syntax: "COLUMNS(array)", description: "Returns the number of columns in a reference." },
    { name: "INDIRECT", category: "Lookup & Reference", syntax: "INDIRECT(ref_text,[a1])", description: "Returns a reference indicated by a text value." },
    { name: "ADDRESS", category: "Lookup & Reference", syntax: "ADDRESS(row_num,column_num,[abs_num])", description: "Returns a reference as text to a single cell in a worksheet." },

    // Financial
    { name: "PMT", category: "Financial", syntax: "PMT(rate,nper,pv,[fv],[type])", description: "Returns the periodic payment for an annuity." },
    { name: "FV", category: "Financial", syntax: "FV(rate,nper,pmt,[pv],[type])", description: "Returns the future value of an investment." },
    { name: "PV", category: "Financial", syntax: "PV(rate,nper,pmt,[fv],[type])", description: "Returns the present value of an investment." },
    { name: "NPER", category: "Financial", syntax: "NPER(rate,pmt,pv,[fv],[type])", description: "Returns the number of periods for an investment." },
    { name: "RATE", category: "Financial", syntax: "RATE(nper,pmt,pv,[fv],[type],[guess])", description: "Returns the interest rate per period of an annuity." },
    { name: "NPV", category: "Financial", syntax: "NPV(rate,value1,[value2],...)", description: "Returns the net present value of an investment based on a series of periodic cash flows and a discount rate." },
    { name: "IRR", category: "Financial", syntax: "IRR(values,[guess])", description: "Returns the internal rate of return for a series of cash flows." },
    { name: "IPMT", category: "Financial", syntax: "IPMT(rate,per,nper,pv,[fv],[type])", description: "Returns the interest payment for an investment for a given period." },
    { name: "PPMT", category: "Financial", syntax: "PPMT(rate,per,nper,pv,[fv],[type])", description: "Returns the payment on the principal for an investment for a given period." },
    { name: "SLN", category: "Financial", syntax: "SLN(cost,salvage,life)", description: "Returns the straight-line depreciation of an asset for one period." },
    { name: "DB", category: "Financial", syntax: "DB(cost,salvage,life,period,[month])", description: "Returns the depreciation of an asset for a specified period using the fixed-declining balance method." },
    { name: "SYD", category: "Financial", syntax: "SYD(cost,salvage,life,per)", description: "Returns the sum-of-years' digits depreciation of an asset for a specified period." },
    { name: "EFFECT", category: "Financial", syntax: "EFFECT(nominal_rate,npery)", description: "Returns the effective annual interest rate." },
    { name: "NOMINAL", category: "Financial", syntax: "NOMINAL(effect_rate,npery)", description: "Returns the annual nominal interest rate." },

    // Information
    { name: "ISBLANK", category: "Information", syntax: "ISBLANK(value)", description: "Returns TRUE if the value is blank." },
    { name: "ISNUMBER", category: "Information", syntax: "ISNUMBER(value)", description: "Returns TRUE if the value is a number." },
    { name: "ISTEXT", category: "Information", syntax: "ISTEXT(value)", description: "Returns TRUE if the value is text." },
    { name: "ISLOGICAL", category: "Information", syntax: "ISLOGICAL(value)", description: "Returns TRUE if the value is a logical value." },
    { name: "ISERROR", category: "Information", syntax: "ISERROR(value)", description: "Returns TRUE if the value is any error value." },
    { name: "ISERR", category: "Information", syntax: "ISERR(value)", description: "Returns TRUE if the value is any error value except #N/A." },
    { name: "ISNA", category: "Information", syntax: "ISNA(value)", description: "Returns TRUE if the value is the #N/A error value." },
    { name: "ISEVEN", category: "Information", syntax: "ISEVEN(number)", description: "Returns TRUE if the number is even." },
    { name: "ISODD", category: "Information", syntax: "ISODD(number)", description: "Returns TRUE if the number is odd." },
    { name: "TYPE", category: "Information", syntax: "TYPE(value)", description: "Returns a number indicating the data type of a value." },
    { name: "ERROR.TYPE", category: "Information", syntax: "ERROR.TYPE(error_val)", description: "Returns a number corresponding to an error type." },
    { name: "NA", category: "Information", syntax: "NA()", description: "Returns the error value #N/A." },

    // Engineering (core)
    { name: "BIN2DEC", category: "Engineering", syntax: "BIN2DEC(number)", description: "Converts a binary number to decimal." },
    { name: "DEC2BIN", category: "Engineering", syntax: "DEC2BIN(number,[places])", description: "Converts a decimal number to binary." },
    { name: "HEX2DEC", category: "Engineering", syntax: "HEX2DEC(number)", description: "Converts a hexadecimal number to decimal." },
    { name: "DEC2HEX", category: "Engineering", syntax: "DEC2HEX(number,[places])", description: "Converts a decimal number to hexadecimal." },
    { name: "DELTA", category: "Engineering", syntax: "DELTA(number1,[number2])", description: "Tests whether two values are equal." },
    { name: "GESTEP", category: "Engineering", syntax: "GESTEP(number,[step])", description: "Tests whether a number is greater than a threshold value." },
  ];

  const AUTOSUM_FUNCS = ["SUM", "AVERAGE", "COUNT", "COUNTA", "MAX", "MIN"];

  function byCategory(category) {
    if (!category || category === "All") return FUNCTIONS.slice();
    if (category === "Most Recently Used") return [];
    return FUNCTIONS.filter(function (f) {
      return f.category === category;
    });
  }

  function findFn(name) {
    const key = String(name || "").toUpperCase();
    for (let i = 0; i < FUNCTIONS.length; i += 1) {
      if (FUNCTIONS[i].name === key) return FUNCTIONS[i];
    }
    return null;
  }

  function searchFns(query, category, recentNames) {
    const q = String(query || "").trim().toLowerCase();
    let list;
    if (category === "Most Recently Used") {
      const recent = recentNames || [];
      list = recent
        .map(function (n) {
          return findFn(n);
        })
        .filter(Boolean);
      if (!list.length) {
        list = ["SUM", "AVERAGE", "IF", "VLOOKUP", "COUNT", "MAX", "MIN"]
          .map(findFn)
          .filter(Boolean);
      }
    } else {
      list = byCategory(category);
    }
    if (!q) return list;
    return list.filter(function (f) {
      return (
        f.name.toLowerCase().indexOf(q) >= 0 ||
        f.description.toLowerCase().indexOf(q) >= 0 ||
        f.syntax.toLowerCase().indexOf(q) >= 0
      );
    });
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  /**
   * Open Insert Function dialog.
   * @param {{recent?:string[], category?:string, onInsert:function(string), onCancel?:function()}} opts
   */
  function openInsertDialog(opts) {
    opts = opts || {};
    const existing = document.querySelector(".oe-fx-dialog-backdrop");
    if (existing) existing.remove();

    let category = opts.category || "Most Recently Used";
    let selected = null;
    const recent = opts.recent || [];

    const backdrop = el("div", "oe-fx-dialog-backdrop");
    const dialog = el("div", "oe-fx-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-label", "Insert Function");

    const header = el("header", "oe-fx-dialog-header");
    header.appendChild(el("h3", "", "Insert Function"));
    const closeX = el("button", "oe-fx-dialog-x", "×");
    closeX.type = "button";
    header.appendChild(closeX);
    dialog.appendChild(header);

    const body = el("div", "oe-fx-dialog-body");

    const searchRow = el("div", "oe-fx-search-row");
    searchRow.appendChild(el("label", "", "Search for a function:"));
    const searchInput = el("input", "oe-fx-search-input");
    searchInput.type = "text";
    searchInput.placeholder =
      "Type a brief description of what you want to do and then click Go";
    const goBtn = el("button", "btn btn-secondary btn-small", "Go");
    goBtn.type = "button";
    const searchLine = el("div", "oe-fx-search-line");
    searchLine.appendChild(searchInput);
    searchLine.appendChild(goBtn);
    searchRow.appendChild(searchLine);
    body.appendChild(searchRow);

    const catRow = el("div", "oe-fx-cat-row");
    catRow.appendChild(el("label", "", "Or select a category:"));
    const catSelect = el("select", "oe-fx-cat-select");
    CATEGORIES.forEach(function (c) {
      const o = el("option");
      o.value = c;
      o.textContent = c;
      if (c === category) o.selected = true;
      catSelect.appendChild(o);
    });
    catRow.appendChild(catSelect);
    body.appendChild(catRow);

    body.appendChild(el("label", "", "Select a function:"));
    const list = el("select", "oe-fx-fn-list");
    list.size = 10;
    body.appendChild(list);

    const help = el("div", "oe-fx-help");
    const helpSyntax = el("strong", "oe-fx-help-syntax", "");
    const helpDesc = el("p", "oe-fx-help-desc", "");
    help.appendChild(helpSyntax);
    help.appendChild(helpDesc);
    body.appendChild(help);

    dialog.appendChild(body);

    const footer = el("footer", "oe-fx-dialog-footer");
    const helpLink = el("span", "oe-fx-help-link muted", "Help on this function");
    const actions = el("div", "oe-fx-dialog-actions");
    const okBtn = el("button", "btn btn-primary", "OK");
    okBtn.type = "button";
    const cancelBtn = el("button", "btn btn-ghost", "Cancel");
    cancelBtn.type = "button";
    actions.appendChild(okBtn);
    actions.appendChild(cancelBtn);
    footer.appendChild(helpLink);
    footer.appendChild(actions);
    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);

    function refreshList() {
      const items = searchFns(searchInput.value, category, recent);
      list.innerHTML = "";
      items.forEach(function (f, idx) {
        const o = el("option");
        o.value = f.name;
        o.textContent = f.name;
        list.appendChild(o);
        if (idx === 0) {
          o.selected = true;
          selected = f;
        }
      });
      updateHelp();
    }

    function updateHelp() {
      const name = list.value;
      selected = findFn(name);
      if (!selected) {
        helpSyntax.textContent = "";
        helpDesc.textContent = itemsEmptyHint();
        return;
      }
      helpSyntax.textContent = selected.syntax;
      helpDesc.textContent = selected.description;
    }

    function itemsEmptyHint() {
      return "No matching functions.";
    }

    function close() {
      backdrop.remove();
      if (typeof opts.onCancel === "function") opts.onCancel();
    }

    function accept() {
      const name = (selected && selected.name) || list.value;
      if (!name) return;
      backdrop.remove();
      if (typeof opts.onInsert === "function") opts.onInsert(name);
    }

    catSelect.addEventListener("change", function () {
      category = catSelect.value;
      refreshList();
    });
    goBtn.addEventListener("click", refreshList);
    searchInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        refreshList();
      }
    });
    list.addEventListener("change", updateHelp);
    list.addEventListener("dblclick", accept);
    okBtn.addEventListener("click", accept);
    cancelBtn.addEventListener("click", close);
    closeX.addEventListener("click", close);
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) close();
    });

    refreshList();
    setTimeout(function () {
      searchInput.focus();
    }, 30);

    return { close: close };
  }

  global.ExcelFormulasLib = {
    CATEGORIES: CATEGORIES,
    FUNCTIONS: FUNCTIONS,
    AUTOSUM_FUNCS: AUTOSUM_FUNCS,
    byCategory: byCategory,
    findFn: findFn,
    searchFns: searchFns,
    openInsertDialog: openInsertDialog,
  };
})(window);
