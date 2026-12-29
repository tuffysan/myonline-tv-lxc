package ink.nilsson.myonlinetv

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.appcompat.app.AppCompatActivity
import ink.nilsson.myonlinetv.databinding.ActivityMainBinding
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private val api = MyOnlineApi()
    private var connectedServer:String?=null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        val prefs = getSharedPreferences("myonline", MODE_PRIVATE)
        binding.serverUrl.setText(prefs.getString("server",""))
        binding.username.setText(prefs.getString("username",""))

        binding.connectButton.setOnClickListener {
            val server = try { ServerSession.normalizeServer(binding.serverUrl.text.toString()) } catch(e:Exception) { binding.status.text=e.message; return@setOnClickListener }
            val user = binding.username.text.toString().trim()
            val pass = binding.password.text.toString()
            if (server.isBlank() || user.isBlank() || pass.isBlank()) {
                binding.status.text = "Enter the server address, username and password."
                return@setOnClickListener
            }
            connectedServer=null;binding.homeActions.visibility=View.GONE
            binding.connectButton.isEnabled = false
            binding.status.text = "Connecting…"
            thread {
                try {
                    val login = try {
                        api.login(server, user, pass)
                    } catch (e: Exception) {
                        throw IllegalStateException("Login request failed: ${e.message}", e)
                    }
                    runOnUiThread {
                        binding.connectButton.isEnabled = true
                        prefs.edit().putString("server",server).putString("username",user).apply()
                        binding.password.setText("")
                        binding.status.text = "Connected as ${login.optString("user",user)} · APK ${BuildConfig.VERSION_NAME}"
                        binding.serverUrl.setText(server)
                        if(login.optBoolean("requirePasswordChange")){binding.status.text="Change your password in the web app, then reconnect.";return@runOnUiThread}
                        connectedServer=server
                        binding.homeActions.visibility = View.VISIBLE
                        binding.liveButton.requestFocus()
                    }
                } catch (e: Exception) {
                    runOnUiThread { binding.connectButton.isEnabled = true; binding.status.text = "Connection/login failed: ${e.message}" }
                }
            }
        }

        binding.liveButton.setOnClickListener { open("live") }
        binding.guideButton.setOnClickListener { open("guide") }
        binding.moviesButton.setOnClickListener { open("movies") }
        binding.seriesButton.setOnClickListener { open("series") }
        binding.youtubeButton.setOnClickListener { startActivity(Intent(this, YouTubeActivity::class.java).putExtra("server", binding.serverUrl.text.toString().trim())) }
    }

    private fun open(mode:String) {
        val server=connectedServer?:return
        startActivity(Intent(this,BrowseActivity::class.java)
            .putExtra("server",server)
            .putExtra("mode",mode))
    }
}
