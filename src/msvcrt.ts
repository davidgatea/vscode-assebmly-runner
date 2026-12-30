/** The usual C functions that a program can import from msvcrt.dll. */
export const cFunctions = new Set(
  `
  clearerr fclose feof ferror fflush fgetc fgetpos fgets fopen fprintf fputc fputs fread freopen
  fscanf fseek fsetpos ftell fwrite getc getchar gets perror printf putc putchar puts remove rename
  rewind scanf setbuf setvbuf sprintf sscanf tmpfile tmpnam ungetc vfprintf vprintf vsprintf
  abort abs atexit atof atoi atol bsearch calloc exit free getenv labs ldiv malloc qsort rand
  realloc srand strtod strtol strtoul system
  memchr memcmp memcpy memmove memset strcat strchr strcmp strcoll strcpy strcspn strerror strlen
  strncat strncmp strncpy strpbrk strrchr strspn strstr strtok
  isalnum isalpha iscntrl isdigit isgraph islower isprint ispunct isspace isupper isxdigit tolower
  toupper
  acos asin atan atan2 ceil cos cosh exp fabs floor fmod frexp ldexp log log10 modf pow sin sinh
  sqrt tan tanh
  asctime clock ctime difftime gmtime localtime mktime strftime time
  _getch _getche _kbhit _putch
  `
    .trim()
    .split(/\s+/),
);
