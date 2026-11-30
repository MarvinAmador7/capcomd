import SwiftUI

@main
struct TinyAppApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}

struct ContentView: View {
    @State private var count = 0
    var body: some View {
        VStack(spacing: 12) {
            Text(Greeting.text(for: "capcomd"))
            Button("Tapped \(count)") { count = Counter.next(count) }
        }
        .padding()
    }
}

enum Greeting {
    static func text(for name: String) -> String { "Hello, \(name)!" }
}

enum Counter {
    static func next(_ n: Int) -> Int { n + 1 }
}
