/**
 * The app's folder under AppData. The Microsoft Store package has its own: Windows would let it
 * change the installer's files in place while keeping new ones private, splitting the local
 * database between the two.
 */
export function userDataFolder(storeBuild: boolean): string {
  return storeBuild ? "Mycellios Store" : "Mycellios Agent";
}
